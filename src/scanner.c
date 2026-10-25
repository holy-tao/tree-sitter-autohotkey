#include "tree_sitter/parser.h"
#include <ctype.h>
#include <string.h>

// This external scanner currently handles lookaheads for:
//  1.  Optional markers ("?") to differentiate them from ternary expressions
//  2.  Function declarations
//  3.  Array expansion markers ("*") to differentiate them from multiplication

// tree-sitter characters are of type int32_t, <ctypes> expects chars, so we roll our own macros

#define is_alpha(c) (((c) >= 'a' && (c) <= 'z') || ((c) >= 'A' && (c) <= 'Z'))
#define is_digit(c) ((c) >= '0' && (c) <= '9')
#define is_xdigit(c) (is_digit(c) || ((c) >= 'a' && (c) <= 'f') || ((c) >= 'A' && (c) <= 'F'))
#define is_alnum(c) (is_alpha(c) || is_digit(c))
#define is_identifier_char(c) (is_alnum(c) || ((c) == '_'))
#define is_eol(c) ((c) == '\r' || (c) == '\n' || (c) == '\0')
#define is_whitespace(c) ((c) == ' ' || (c) == '\t' || (c) == '\n' || (c) == '\r')
// tolower() from <ctype.h> isn't in the symbol set available to Wasm parsers, and
// every use here is on ASCII bytes (key names, identifiers), so roll our own.
#define ascii_tolower(c) (((c) >= 'A' && (c) <= 'Z') ? ((c) + 32) : (c))

#define STRCASEEQ_ANY_1(s, a)          strcaseeq(s, a)
#define STRCASEEQ_ANY_2(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_1(s, __VA_ARGS__)
#define STRCASEEQ_ANY_3(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_2(s, __VA_ARGS__)
#define STRCASEEQ_ANY_4(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_3(s, __VA_ARGS__)
#define STRCASEEQ_ANY_5(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_4(s, __VA_ARGS__)
#define STRCASEEQ_ANY_6(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_5(s, __VA_ARGS__)
#define STRCASEEQ_ANY_7(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_6(s, __VA_ARGS__)
#define STRCASEEQ_ANY_8(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_7(s, __VA_ARGS__)
#define STRCASEEQ_ANY_9(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_8(s, __VA_ARGS__)
#define STRCASEEQ_ANY_10(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_9(s, __VA_ARGS__)
#define STRCASEEQ_ANY_11(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_10(s, __VA_ARGS__)
#define STRCASEEQ_ANY_12(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_11(s, __VA_ARGS__)
#define STRCASEEQ_ANY_13(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_12(s, __VA_ARGS__)
#define STRCASEEQ_ANY_14(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_13(s, __VA_ARGS__)
#define STRCASEEQ_ANY_15(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_14(s, __VA_ARGS__)
#define STRCASEEQ_ANY_16(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_15(s, __VA_ARGS__)
#define STRCASEEQ_ANY_17(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_16(s, __VA_ARGS__)
#define STRCASEEQ_ANY_18(s, a, ...)     strcaseeq(s, a) || STRCASEEQ_ANY_17(s, __VA_ARGS__)

#define _STRCASEEQ_ANY_N(_1,_2,_3,_4,_5,_6,_7,_8,_9,_10,_11,_12,_13,_14,_15,_16,_17,_18,N,...) STRCASEEQ_ANY_##N
/// Performs a case-insensitive comparison of `s` against up to 12 character arrays, returns true if any match
#define strcaseeq_any(s, ...) \
    (_STRCASEEQ_ANY_N(__VA_ARGS__, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1)(s, __VA_ARGS__))

/// Skips all whitespace, including newlines
#define skip_whitespace(lexer)  while (is_whitespace((lexer)->lookahead)) { \
                                  (lexer)->advance(lexer, true);            \
                                }

// Skip characters until we hit a whitespace character or eof
#define skip_to_whitespace(lexer) while(!is_whitespace((lexer)->lookahead) && !is_eof(lexer)) { \
                                    (lexer)->advance(lexer, false);                             \
                                  }

// `is_eol` deliberately counts '\0' as a line ending, but at EOF `advance` is a no-op and the
// lookahead stays 0 forever - so the EOF check is what terminates this loop, not the predicate.
#define skip_eol(lexer) while(is_eol((lexer)->lookahead) && !is_eof(lexer)) { \
                          (lexer)->advance(lexer, true);                      \
                        }

#define is_eof(lexer) ((lexer)->eof(lexer))

/// Check to see if a character is a hotkey modifier symbol
#define is_hotkey_modifier(c) ((c) && strchr("^!#+<>~$", c))

/// Check to see if an identifier is an AltTab command
#define is_alttab_command(ident) \
  (strcaseeq_any(ident, "AltTab", "ShiftAltTab", "AltTabMenu", "AltTabAndMenu", "AltTabMenuDismiss"))

/// Check to see if ident is an operator keyword like "and" or "is". Get `ident` from skip_identifier
#define is_operator_keyword(ident) \
  (strcaseeq_any(ident, "and", "not", "is", "or", "contains"))

/// Check to see if a character could start an operator keyword
#define starts_operator_keyword(c) ((c) && strchr("aAnNiIoOcC", c))

/// Check to see if ident is a control-flow keyword like "if"
#define is_flow_keyword(ident) \
  (strcaseeq_any(ident, "if", "else", "while", "for", "loop", "throw", "try", "catch", \
    "finally", "break", "continue", "as", "in", "switch", "case", "default", "goto", "return"))

/// Check to see if ident is a reserved word in general
#define is_keyword(ident) (is_operator_keyword(ident) || is_flow_keyword(ident))

enum TokenType {
  OPTIONAL_MARKER,
  FUNCTION_DEF_MARKER,
  METHOD_DEF_MARKER,
  EMPTY_ARG,
  IMPLICIT_CONCAT_MARKER,
  CONTINUATION_SECTION_START,
  CONTINUATION_NEWLINE,
  EOL,
  BLOCK_COMMENT,
  ARRAY_EXPANSION_MARKER,
  HOTKEY_DOUBLE_COLON,
  REMAP_DOUBLE_COLON,
  EXPORT_DEF_MARKER,
  OTB_BRACE,
  VALUE_START,
  CLASS_DECL_MARKER,
  HOTKEY_AND,
  HOTKEY_UP
};

void *tree_sitter_autohotkey_external_scanner_create() { return NULL; }
void tree_sitter_autohotkey_external_scanner_destroy(void *payload) {}
void tree_sitter_autohotkey_external_scanner_reset(void *payload) {}
unsigned tree_sitter_autohotkey_external_scanner_serialize(void *payload, char *buffer) { return 0; }
void tree_sitter_autohotkey_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {}

/// @brief Skips an identifier, returning its length and putting up to the first `buf_size` characters of it into
///        `buf` for later comparison.
///
/// @param lexer the lexer
/// @param buf buffer in which to store characters. Can be null (but `buf_size` must be 0)
/// @param buf_size size of `buf` in characters
/// @return the total number of characters skipped, which may exceed `buf_size - 1`
static int skip_identifier(TSLexer *lexer, char *buf, int buf_size) {
  int len = 0;
  while (is_identifier_char(lexer->lookahead)) {
    if (buf && len < buf_size - 1) {
      buf[len] = (char)(lexer->lookahead);
    }
    len++;
    lexer->advance(lexer, false);
  }

  if (buf && buf_size > 0)
    buf[len < buf_size ? len : buf_size - 1] = '\0';

  return len;
}

/// @brief Skips horizontal whitespace (not including newlines)
/// @param lexer lexer
/// @return true if any space was skipped, false if not
static inline bool skip_horizontal_ws(TSLexer *lexer) {
  bool skipped = false;

  while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
    lexer->advance(lexer, false);
    skipped = true;
  }

  return skipped;
}

/// @brief Case-insensitive string comparison
static inline bool strcaseeq(const char *a, const char *b) {
  while (*a && *b) {
    if (ascii_tolower(*a) != ascii_tolower(*b)){
      return false;
    }
    a++; b++;
  }
  return *a == *b;
}

/// @brief Forward scan to see if the next statement is a function or method declaration. This is required to
///        differentiate `function_call block` from `function_declaration`, since e.g. `MyFunnc(arg)` could be the 
///        start of either. Methods and functions are structurally similar but have slightly different naming
///        constraints
///        Call `lexer->mark_end` before this
/// @param lexer tree-sitter lexer
/// @param method true to scan for a method instead of a function
/// @return true if the next statement is a function declaration, false otherwise
/// @brief Given the lexer is positioned immediately after a (potential) function name, check whether a
///        function head and body follow: `( ... )` then either `{` or `=>`. Advances the lexer.
/// @param lexer tree-sitter lexer
/// @param block_only if true, only a block body `{` counts (a fat-arrow `=>` body does not)
/// @return true if a function head + body follows
static bool is_function_body_follows(TSLexer *lexer, bool block_only) {
  // Expect '('
  if (lexer->lookahead != '(') {
    return false;
  }
  lexer->advance(lexer, false);

  // Match parens...
  int depth = 1;
  while (depth > 0 && lexer->lookahead != 0) {
    if (lexer->lookahead == '(') depth++;
    else if (lexer->lookahead == ')') depth--;
    lexer->advance(lexer, false);
  }
  if (depth != 0) return false;

  // Skip all whitespace (including newlines), check for '{' or '=>'
  skip_whitespace(lexer);

  // Function body can start with either '{' or '=>'
  if (lexer->lookahead == '{') {
    return true;
  }
  if (!block_only && lexer->lookahead == '=') {
    lexer->advance(lexer, false);
    return lexer->lookahead == '>';
  }

  return false;
}

/// @brief Given `word` is the already-read leading identifier and the lexer is positioned
///        immediately after it, determine whether a function/method head + body follows,
///        handling an optional `static` prefix. Shared by is_function_declaration and the
///        class/struct declaration-marker fall-through (both read the leading word first).
/// @param lexer tree-sitter lexer, positioned right after `word`
/// @param word the already-read leading identifier
/// @param method true when scanning for a method (methods may shadow keywords; functions may not)
/// @return true if a function head + body follows
static bool function_body_follows_after_word(TSLexer *lexer, const char *word, bool method) {
  // Methods can be static, as can functions that aren't in the auto-execute section
  if (strcaseeq(word, "static")) {
    if (!skip_horizontal_ws(lexer)) {
      return false;  // need space after static
    }

    if (!is_identifier_char(lexer->lookahead)) {
       return false;
    }

    // don't need to capture name but there must be an identifier after 'static'
    if(skip_identifier(lexer, NULL, 0) == 0) {
      return false;
    }
  }
  else if(!method && is_keyword(word)) {
    // Functions cannot shadow keywords (methods can)
    return false;
  }

  return is_function_body_follows(lexer, false);
}

static bool is_function_declaration(TSLexer *lexer, bool method) {
  // Skip any leading whitespace (including newlines)
  skip_whitespace(lexer);

  if (!is_identifier_char(lexer->lookahead)) {
    return false;
  }

  char ident[16];
  skip_identifier(lexer, ident, sizeof(ident));

  return function_body_follows_after_word(lexer, ident, method);
}

/// @brief Given the lexer is positioned immediately after the `export` keyword, determine whether a real
///        Export *declaration* follows (as opposed to an ordinary use of a function/variable named
///        "export", which v2.0 backward-compat preserves). Per the docs, a declaration follows when the
///        next word is `default`, `global`, `class` or `struct`, or when it is a block-bodied function
///        definition `Name(...) {`. A fat-arrow body, a bare name (`export MyVar`) or a call
///        (`export(...)`) are not declarations. Advances the lexer.
/// @param lexer tree-sitter lexer
/// @return true if an export declaration follows
static bool export_decl_follows(TSLexer *lexer) {
  // A declaration always has whitespace after the keyword; `export(...)` (a call) does not.
  if (!skip_horizontal_ws(lexer)) {
    return false;
  }

  if (!is_identifier_char(lexer->lookahead)) {
    return false;  // e.g. `export {`, `export "str"` — not a declaration
  }

  char w[16];
  skip_identifier(lexer, w, sizeof(w));

  // Keyword followers unambiguously begin a declaration.
  if (strcaseeq_any(w, "default", "global", "class", "struct")) {
    return true;
  }

  // Otherwise it must be a block-bodied function definition `Name(...) {`.
  return is_function_body_follows(lexer, true);
}

/// @brief Check to see if the next token is an optional marker (as opposed to the "?" of a
///        ternary expression)
/// @param lexer the lexer
/// @return true if an optional marker, false otherwise
static bool is_optional_marker(TSLexer *lexer) {
  // must be a "?"
  if( lexer->lookahead != '?') {
    return false;
  }

  // Consume the '?'
  lexer->advance(lexer, false);

  // The token is just the '?'. Mark the end here so the follower lookahead below
  // (which may advance past '.', whitespace, etc.) does not get folded into it.
  lexer->mark_end(lexer);

  // An immediately-adjacent '?' is the '??' (or-maybe) operator, not a maybe
  // marker followed by a ternary.
  if (lexer->lookahead == '?') {
    return false;
  }

  // Skip whitespace after '?' (including newlines) as pure lookahead. Do not consume
  // the '?' characters, as this would result in a zero-width marker.
  while (is_whitespace(lexer->lookahead)) {
    lexer->advance(lexer, false);
  }

  // Check that what follows is one of the legal followers. Per AHK docs these are
  // )]},:?. — but two of those need care:
  //   '.' : starts an optional chain (x?.y), but `cond ? .5 : x` is a ternary
  //         whose true branch is the float .5. Only treat '.' as a marker
  //         follower when it is followed by a member-access start (a letter, '_',
  //         or '%' deref) — never a digit, which would be a float.
  //   '?' : a ternary following a maybe operand, e.g. `a? ? b : c`. Only reached
  //         here when whitespace separated the two '?' (the adjacent '??' case
  //         was already handled above as or-maybe).
  if (lexer->lookahead == '.') {
    lexer->advance(lexer, false);
    return is_alpha(lexer->lookahead) || lexer->lookahead == '_' || lexer->lookahead == '%';
  }

  return strchr(")]},:?", lexer->lookahead);
}

/// @brief Determines whether the currenty token is an empty arg. Call mark_end before
///        calling this
/// @param lexer the lexer
/// @param allow_newline when true, the comma that delimits the empty arg may be on a later
///        line, e.g. in
///            [
///              "one",
///              ,
///              "three"
///            ]
/// @return true if an empty argument, false otherwise
static bool is_empty_arg(TSLexer *lexer, bool allow_newline) {
  if (allow_newline) {
    skip_whitespace(lexer);
  } else {
    skip_horizontal_ws(lexer);
  }

  // We don't track empty args for trailing commas because MsgBox("Hello",) is syntactically identical
  // to just MsgBox("Hello"). Also, it's kind of a nightmare
  return (lexer->lookahead == ',');
}
// Note: +, - excluded (could be unary in concat context)
#define is_operator_start(c) ((c) && strchr("?*/<>=^|&!~:.,", c))

/// Characters that can start a single expression
#define is_expression_start(c) ((c) && (is_identifier_char(c) || strchr("_\"'(+-%", c)))

/// @brief Determines whether this is implicit concatenation. As a side effect, may call `lexer->mark_end`. Definitely
///        calls it if it returns true.
/// @param lexer the lexer
/// @param allow_newline when true, the whitespace separating the two operands may include
///        newlines. For use in continuation-by-enclosure contexts
/// @param ws_skipped whether the caller already skipped whitespace following the left operand
/// @return true if implicit concatenation, false otherwise
static bool is_implicit_concatenation(TSLexer *lexer, bool allow_newline, bool ws_skipped) {

  // Must be followed by whitespace. When newlines are allowed to separate the operands, they are
  // skipped with advance(false) so the marker still starts right after the left operand.
  bool skipped = ws_skipped;
  while (lexer->lookahead == ' ' || lexer->lookahead == '\t' ||
         (allow_newline && (lexer->lookahead == '\n' || lexer->lookahead == '\r'))) {
    lexer->advance(lexer, false);
    skipped = true;
  }
  if(!skipped) {
    return false;
  }

  // Cannot hit EOL (or EOF). When allow_newline is set, any newline was already consumed above.
  if(is_eol(lexer->lookahead) || is_eof(lexer)) {
    return false;
  }

  // Can't be an operator
  if(is_operator_start(lexer->lookahead)) {
    return false;
  }

  if(is_expression_start(lexer->lookahead)) {
    // Prefix addition/subtraction can't start implicit concatenation for some reason
    if(lexer->lookahead == '+') {
      // mark end here so we don't consume the operator
      lexer->mark_end(lexer);

      lexer->advance(lexer, false);
      // if ++ or we skipped any space, return false
      if(skip_horizontal_ws(lexer) || lexer->lookahead == '+' || is_eof(lexer)) {
        return false;
      }

      skip_horizontal_ws(lexer);
      return !is_eof(lexer) && is_expression_start(lexer->lookahead);
    }
    else if(lexer->lookahead == '-') {
      // mark end here so we don't consume the operator
      lexer->mark_end(lexer);

      lexer->advance(lexer, false);
      // if -- or we skipped any space, return false
      if(skip_horizontal_ws(lexer) || lexer->lookahead == '-' || is_eof(lexer)) {
        return false;
      }

      skip_horizontal_ws(lexer);
      return !is_eof(lexer) && is_expression_start(lexer->lookahead);
    }

    // consume the whitespace we skipped and prevent consumption of the identifier below
    lexer->mark_end(lexer);

    // Check to see if this is an operator keyword
    if(starts_operator_keyword(lexer->lookahead)) {
      char ident[16];
      int len = skip_identifier(lexer, ident, sizeof(ident));

      if(len < (int)sizeof(ident) && is_operator_keyword(ident)) {
        return false;
      }
    }

    return true;
  }

  return false;
}

/// Result of is_continuation_start. The distinction matters because is_continuation_start
/// advances the shared lexer past a leading '(' to inspect continuation options; on failure the
/// caller must know whether that '(' was consumed so it does not fall through to the
/// function/method-def marker checks and misread `(name(params) {` as a declaration.
typedef enum {
  CONT_NONE,        ///< Not a continuation, and no '(' was consumed (safe to try other tokens).
  CONT_YES,         ///< A continuation section start was found and consumed.
  CONT_PAREN_EXPR   ///< A '(' was consumed but it begins a parenthesized expression, not a section.
} ContinuationResult;

/// @brief Checks to see if this is the start of a continuation section. If one is found, the token is consumed,
///        and mark-end is called
/// @param lexer the lexer.
/// @return CONT_YES if a continuation start was found; CONT_PAREN_EXPR if a leading '(' was
///         consumed but is not a continuation; CONT_NONE otherwise (no '(' consumed).
static ContinuationResult is_continuation_start(TSLexer* lexer) {
  skip_horizontal_ws(lexer);
  if(is_eof(lexer))
    return CONT_NONE;

  if(!is_eol(lexer->lookahead)) {
    // "(" must start on new line
    return CONT_NONE;
  }

  skip_whitespace(lexer);
  if(lexer->lookahead != '(') {
    return CONT_NONE;
  }

  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  skip_horizontal_ws(lexer);

  // scan ahead to ensure that we only find continuation options up until the newline. Anything else and this can't
  // be a continuation section start

  char opt[10] = {0};

  while(!is_eol(lexer->lookahead)) {
    if(is_eof(lexer)) {
      return CONT_PAREN_EXPR;
    }

    memset(opt, '\0', sizeof(opt));

    switch(lexer->lookahead) {
      case 'j':
      case 'J':
        //Join - ensure the first 4 characters are "join" and skip past the rest
        skip_identifier(lexer, opt, 5);
        if(!strcaseeq(opt, "join")) {
          return CONT_PAREN_EXPR;
        }

        // skip the delimiter, which might not have been skipped in skip_identifier if it contains non-identifier
        // characters
        skip_to_whitespace(lexer);
        skip_horizontal_ws(lexer);
        continue;

      case 'c':
      case 'C':
        //Comment
        skip_identifier(lexer, opt, sizeof(opt));
        if(!strcaseeq_any(opt, "comments", "comment", "com", "c")) {
          return CONT_PAREN_EXPR;
        }

        skip_horizontal_ws(lexer);
        continue;

      case 'l':
      case 'L':
      case 'r':
      case 'R':
        // ltrim or rtrim option
        skip_identifier(lexer, opt, sizeof(opt));
        if(!strcaseeq_any(opt, "ltrim", "ltrim0", "rtrim0")) {
          return CONT_PAREN_EXPR;
        }

        skip_horizontal_ws(lexer);
        continue;

      case '`':
        // literal backtick option, allowed
        lexer->advance(lexer, false);
        skip_horizontal_ws(lexer);
        continue;

      default:
        // not a continuation section option
        return CONT_PAREN_EXPR;
    }
  }

  return CONT_YES;
}

/// @brief Scans for a newline - to be used in continuation sections. The newline is consumed and mark_end is called
///        if one is found. The grammar should be careful about when this is used - whitespace is generally not
///        significant.
/// @param lexer the lexer
/// @return true if a newline was found, false if not
static bool scan_continuation_newline(TSLexer *lexer) {
  skip_horizontal_ws(lexer);
  if(is_eof(lexer))
    return false;

  if(is_eol(lexer->lookahead)) {
    // Keep leading whitespace after the newline since it may be relevant to users
    skip_eol(lexer);
    lexer->mark_end(lexer);
    return true;
  }

  return false;
}

/// @brief Checks if we're at the end of a directive line (newline, EOF, or comment start).
/// @param lexer the lexer
/// @return true if at a line boundary, false otherwise
static bool is_last_element(TSLexer *lexer) {
  skip_horizontal_ws(lexer);
  return is_eof(lexer) || is_eol(lexer->lookahead) || lexer->lookahead == ';';
}

/// @brief Skips whitespace (including newlines), line comments and block comments, then consumes
///        and returns the first character of actual code. Comments are grammar `extras`, so a
///        lookahead that wants to inspect "the next real character" has to step over them.
///
/// @param lexer the lexer
/// @return the first code character, already consumed; 0 at EOF
static int32_t next_code_char(TSLexer *lexer) {
  for (;;) {
    while (is_whitespace(lexer->lookahead))
      lexer->advance(lexer, false);

    if (is_eof(lexer))
      return 0;

    if (lexer->lookahead == ';') {
      while (!is_eol(lexer->lookahead) && !is_eof(lexer))
        lexer->advance(lexer, false);
      continue;
    }

    if (lexer->lookahead == '/') {
      lexer->advance(lexer, false);
      if (lexer->lookahead != '*')
        return '/';  // a lone '/' is the division operator, not a comment
      lexer->advance(lexer, false);

      while (!is_eof(lexer)) {
        if (lexer->lookahead != '*') {
          lexer->advance(lexer, false);
          continue;
        }
        lexer->advance(lexer, false);
        if (lexer->lookahead == '/') {
          lexer->advance(lexer, false);
          break;
        }
      }
      continue;
    }

    int32_t c = lexer->lookahead;
    lexer->advance(lexer, false);
    return c;
  }
}

/// @brief Scans the rest of the current line for an unquoted "::", i.e. decides whether the line
///        defines a hotkey (or remap). This is what lets the hotkey-modifier characters
///        (`* + - < >`) also act as continuation operators.
///
/// @param lexer the lexer, positioned anywhere on the line being tested
/// @return true if an unquoted "::" appears before the end of the line
static bool line_defines_hotkey(TSLexer *lexer) {
  while (!is_eol(lexer->lookahead) && !is_eof(lexer)) {
    int32_t c = lexer->lookahead;

    if (c == '"' || c == '\'') {
      lexer->advance(lexer, false);
      while (!is_eol(lexer->lookahead) && !is_eof(lexer) && lexer->lookahead != c) {
        if (lexer->lookahead == '`')
          lexer->advance(lexer, false);  // escape: the next character is literal
        lexer->advance(lexer, false);
      }
      if (lexer->lookahead == c)
        lexer->advance(lexer, false);
      continue;
    }

    if (c == ':') {
      lexer->advance(lexer, false);
      if (lexer->lookahead == ':')
        return true;
      continue;
    }

    lexer->advance(lexer, false);
  }

  return false;
}

/// @brief Decides whether a leading ':' opens a hotstring definition rather than continuing a
///        ternary from the previous line.
///
/// @param lexer the lexer, positioned just *after* the ':' (see next_code_char's contract)
/// @return true if the line looks like a hotstring definition
static bool starts_hotstring(TSLexer *lexer) {
  while (is_alnum(lexer->lookahead) || lexer->lookahead == ' ' ||
         lexer->lookahead == '*' || lexer->lookahead == '?' || lexer->lookahead == '-') {
    lexer->advance(lexer, false);
  }

  return lexer->lookahead == ':';
}

/// @brief Determines whether the line following the current position begins with an expression
///        "continuation operator", which per AHK's rules merges it with the line above rather than
///        starting a new statement (see docs Scripts.htm, "Continuation operator": a line that
///        starts with a comma or any other expression operator, except ++ and --, is joined to the
///        previous line). Called only when EOL is otherwise valid and the current line has already
///        ended, so suppressing EOL lets the expression continue onto the next line.
///
///
/// @param lexer the lexer, positioned at the end of the current (already terminated) line
/// @param is_comma out (may be NULL): set to true when the continuation operator is a ','. At a
///        position where an argument is expected, such a comma also delimits an empty argument -
///        see the EMPTY_ARG handling in the scan function.
/// @return true if the next line continues the current expression and EOL should be suppressed
static bool starts_continuation_line(TSLexer *lexer, bool *is_comma) {
  // Advance to the first non-blank, non-comment character of the following line(s). Comments are
  // grammar `extras`, so they may sit between the operand and the continuation operator.
  // NOTE: next_code_char *consumes* what it returns, so `lexer->lookahead` below is the character
  // after the operator - which is exactly what each case needs to test.
  int32_t c = next_code_char(lexer);

  if (is_comma) {
    // A ',' followed by ':' is the ",::" hotkey definition, not a continuation (see below).
    *is_comma = (c == ',' && lexer->lookahead != ':');
  }

  switch(c) {
    case 0:     // EOF
      return false;
    case '.':   // member access / concatenation, but not a float (".5") or the "." hotkey (".::")
      return !is_digit(lexer->lookahead) && lexer->lookahead != ':';
    case ',':   // comma continuation
    case '?':   // ternary true-branch, and or-maybe "??"
    case '/':   // division "/" and "//" ("/*" was already eaten as a comment by next_code_char)
    case '=':   // comparison "=" and "=="
      // ':' means the operator is actually the hotkey definition (",::", "?::", "/::", "=::")
      return lexer->lookahead != ':';
    case ':':   // ternary false-branch, but not a hotstring definition
      return !starts_hotstring(lexer);
    case '+':   // addition, but "++" is the documented exception - it starts a new statement
    case '-':   // subtraction, likewise "--"
      if (lexer->lookahead == c)
        return false;
      return !line_defines_hotkey(lexer);
    case '*':   // multiplication / "**"        - also the wildcard hotkey prefix
    case '<':   // "<", "<=", "<<"              - also the left-modifier hotkey prefix
    case '>':   // ">", ">=", ">>", ">>>"       - also the right-modifier hotkey prefix
    case '&':   // bitwise-and "&", logical-and "&&", reference "&x" - also the "&" hotkey ("&::")
    case '|':   // bitwise-or "|", logical-or "||"                   - also the "|" hotkey ("|::")
      return !line_defines_hotkey(lexer);
    default:
      if(starts_operator_keyword(c)) {
        // Word operators: a line may start with "and", "or" or "is" to continue the previous line.
        char word[16] = {0};
        word[0] = (char)c;  // next_code_char already consumed the word's first letter
        skip_identifier(lexer, word + 1, sizeof(word) - 1);
        return (lexer->lookahead == ' ' || lexer->lookahead == '\t') &&
               strcaseeq_any(word, "and", "or", "is");
      }
      return false;
  }
}

/// @brief Scans for a block comment. In AHK v2, block comments open with /* and close with */,
///        but the closing */ must be the LAST non-whitespace content on its line. A */ followed by
///        more content on the same line does NOT close the comment.
/// @param lexer the lexer (should be positioned at the start of the potential comment)
/// @return true if a block comment was found and consumed
static bool scan_block_comment(TSLexer *lexer) {
  // Must start with /*
  if (lexer->lookahead != '/') return false;
  lexer->advance(lexer, false);
  if (lexer->lookahead != '*') return false;
  lexer->advance(lexer, false);

  // Scan for closing */ that is either the first or last non-whitespace on its line
  while (!lexer->eof(lexer)) {
    bool is_line_start = is_eol(lexer->lookahead);
    if (is_line_start)
      lexer->advance(lexer, false);
    
    if (lexer->lookahead == '*') {
      lexer->advance(lexer, false);
      if (lexer->eof(lexer)) return false;

      if (lexer->lookahead == '/') {
        lexer->advance(lexer, false);

        // Check if this */ is the last non-whitespace before EOL/EOF
        while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
          lexer->advance(lexer, false);
        }

        if (is_line_start || is_eol(lexer->lookahead) || lexer->eof(lexer)) {
          // Consume the newline, if any
          if (lexer->lookahead == '\r') lexer->advance(lexer, false);
          if (lexer->lookahead == '\n') lexer->advance(lexer, false);

          // Consume leading whitespace on the next line so that indentation after the
          // comment isn't misinterpreted as implicit concatenation whitespace.
          // We must use advance(false) here, NOT advance(true), because advance(true)
          // moves the token START position forward, which would collapse the span.
          while ((lexer->lookahead == ' ' || lexer->lookahead == '\t') && !lexer->eof(lexer)) {
            lexer->advance(lexer, false);
          }

          lexer->mark_end(lexer);
          return true;
        }

        // */ was not at start or end of line — continue scanning the comment body
        continue;
      }
      // * not followed by /, continue
      continue;
    }
    lexer->advance(lexer, false);
  }

  // The interpreter allows block comments to be unterminated at EOF
  lexer->mark_end(lexer);
  return true;
}

/// @brief Checks if an identifier is a valid AHK key name for remap destinations.
///        See: https://www.autohotkey.com/docs/v2/KeyList.htm
/// @param key null-terminated key name buffer
/// @param len actual length of the identifier (may exceed buffer if truncated)
/// @return true if the identifier is a recognized key name
static bool is_remap_key(const char *key, int len) {
  if (len == 0) return false;

  // Single alphanumeric character is always a valid key (letter or digit key)
  if (len == 1) return is_alnum(key[0]);

  switch (ascii_tolower(key[0])) {
    case 'a':
      return strcaseeq_any(key, "Alt", "AppsKey"); 

    case 'b':
      return strcaseeq_any(key, "Backspace", "BS", "Browser_Back", "Browser_Forward", "Browser_Refresh", 
        "Browser_Stop", "Browser_Search", "Browser_Favorites", "Browser_Home");

    case 'c':
      return strcaseeq_any(key, "CapsLock", "Control", "Ctrl", "CtrlBreak"); 

    case 'd':
      return strcaseeq_any(key, "Delete", "Del", "Down"); 

    case 'e':
      return strcaseeq_any(key, "End", "Enter", "Escape", "Esc"); 

    case 'f':
      // F1-F24
      if (len >= 2 && len <= 3 && is_digit(key[1])) {
        int num = key[1] - '0';
        if (len == 3) {
          if (!is_digit(key[2])) return false;
          num = num * 10 + (key[2] - '0');
        }
        return num >= 1 && num <= 24;
      }
      return false;

    case 'h':
      return strcaseeq_any(key, "Help", "Home");

    case 'i':
      return strcaseeq_any(key, "Insert", "Ins"); 

    case 'l':
      return strcaseeq_any(key, "LAlt", "Launch_Mail", "Launch_Media", "Launch_App1", "Launch_App2",
        "LButton", "LControl", "LCtrl", "Left", "LShift", "LWin"); 

    case 'm':
      return strcaseeq_any(key, "MButton", "Media_Next", "Media_Prev", "Media_Stop", "Media_Play_Pause"); 

    case 'n':
      if (strcaseeq(key, "NumLock")) return true;
      // Numpad keys: Numpad0-9 and named variants
      if (len >= 7 && ascii_tolower(key[1]) == 'u' && ascii_tolower(key[2]) == 'm' &&
          ascii_tolower(key[3]) == 'p' && ascii_tolower(key[4]) == 'a' && ascii_tolower(key[5]) == 'd') {
        const char *suffix = key + 6;

        if (len == 7 && is_digit(suffix[0])) return true;  // Numpad0-Numpad9

        return strcaseeq_any(suffix, "Ins", "End", "Down", "PgDn", "Left", "Clear", "Right", "Home",
          "Up", "PgUp", "Del", "Dot", "Div", "Mult", "Add", "Sub", "Enter");
      }
      return false;

    case 'p':
      return strcaseeq_any(key, "Pause", "PgDn", "PgUp", "PrintScreen"); 

    case 'r':
      return strcaseeq_any(key, "RAlt", "RButton", "RControl", "RCtrl", "Right", "RShift", "RWin");

    case 's':
      if (strcaseeq_any(key, "ScrollLock", "Shift", "Sleep", "Space")) {
        return true;
      }
      // Sc scan codes: Sc followed by 3 hex digits
      if (len == 5 && ascii_tolower(key[1]) == 'c') {
        return is_xdigit(key[2]) && is_xdigit(key[3]) && is_xdigit(key[4]);
      }
      return false;

    case 't':
      return strcaseeq_any(key, "Tab");

    case 'u':
      return strcaseeq_any(key, "Up");

    case 'v':
      if (strcaseeq_any(key, "Volume_Mute", "Volume_Down", "Volume_Up")) {
        return true;
      }
      // Vk virtual key codes: Vk followed by 2 hex digits
      if (len == 4 && ascii_tolower(key[1]) == 'k') {
        return is_xdigit(key[2]) && is_xdigit(key[3]);
      }
      return false;

    case 'w':
      return strcaseeq_any(key, "WheelDown", "WheelUp", "WheelLeft", "WheelRight");

    case 'x':
      return strcaseeq_any(key, "XButton1", "XButton2");

    default:
      return false;
  }
}

/// @brief Emit an empty arg for an unenclosed argument list continued by a leading comma.
///            Foo "one",
///            ,
///            , "four"
///        Normally, call statement argument lists are assumed to be one line, but a trailing
///        comma meets line continuation requirements I guess.
///
///        `lexer->mark_end` must already have been called at the scan's start position - the
///        emitted token is zero-width there, not at the comma.
/// @param lexer the lexer
/// @param valid_symbols the scan's valid_symbols
/// @param leading_comma whether starts_continuation_line reported a ',' continuation operator
/// @return true if EMPTY_ARG was emitted, false if the caller should keep suppressing EOL
static bool emit_empty_arg_for_continuation(TSLexer *lexer, const bool *valid_symbols, bool leading_comma) {
  if (!leading_comma || !valid_symbols[EMPTY_ARG]) {
    return false;
  }

  lexer->result_symbol = EMPTY_ARG;
  return true;
}

/// @brief Main scan function. See https://tree-sitter.github.io/tree-sitter/creating-parsers/4-external-scanners.html#scan
/// @param payload no touching
/// @param lexer the lexer, see the link above
/// @param valid_symbols list of external tokens expected by the parser
/// @return true if a token was succesfuly lexed, false otherwise. Set lexer->result_symbol before returning true
bool tree_sitter_autohotkey_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
  // Check optional marker vs ternary operator
  if (valid_symbols[OPTIONAL_MARKER]) {
    if (is_optional_marker(lexer)) {
      lexer->result_symbol = OPTIONAL_MARKER;
      return true;
    }
  }

  // Whether horizontal whitespace was skipped below, for is_implicit_concatenation, which requires it
  bool hspace_skipped = false;

  // Hotkey `&` combinator (`a & b::`) and `up` suffix (`a up::`).
  if (valid_symbols[HOTKEY_AND] || valid_symbols[HOTKEY_UP]) {
    while (lexer->lookahead == ' ' || lexer->lookahead == '	') {
      lexer->advance(lexer, true);
      hspace_skipped = true;
    }

    if (hspace_skipped && valid_symbols[HOTKEY_AND] && lexer->lookahead == '&') {
      lexer->advance(lexer, false);
      lexer->mark_end(lexer);

      if ((lexer->lookahead == ' ' || lexer->lookahead == '	') && line_defines_hotkey(lexer)) {
        lexer->result_symbol = HOTKEY_AND;
        return true;
      }

      // An ordinary '&' operator, which the internal lexer handles; no external token starts with it
      return false;
    }

    if (hspace_skipped && valid_symbols[HOTKEY_UP] &&
        (lexer->lookahead == 'u' || lexer->lookahead == 'U')) {
      lexer->mark_end(lexer);  // zero-width, for the implicit concat fallback below

      char word[16];
      int len = skip_identifier(lexer, word, sizeof(word));

      if (len == 2 && strcaseeq(word, "up")) {
        lexer->mark_end(lexer);
        if (line_defines_hotkey(lexer)) {
          lexer->result_symbol = HOTKEY_UP;
          return true;
        }

        // Past the point where a zero-width marker could be emitted.
        return false;
      }

      // Some other word - the lexer is already past it, so this has to finish the job of the
      // implicit concatenation check below. That check can never succeed when EMPTY_ARG is valid,
      // since is_empty_arg consumes the whitespace it requires.
      if (valid_symbols[IMPLICIT_CONCAT_MARKER] && !valid_symbols[EMPTY_ARG] &&
          !(len < (int)sizeof(word) && is_operator_keyword(word))) {
        lexer->result_symbol = IMPLICIT_CONCAT_MARKER;
        return true;
      }

      return false;
    }
  }

  // OTB ("one true brace") marker: a zero-width token emitted only when the next '{' is on the
  // same line — i.e. reached after skipping only horizontal whitespace, with no intervening
  // newline. It lets the grammar require an unenclosed function-expression body's brace to be
  // OTB (`f() {`), so that `f()` followed by a brace on the *next* line is read as a call plus a
  // separate block rather than a function expression. Only valid right after a function head.
  if (valid_symbols[OTB_BRACE]) {
    lexer->mark_end(lexer);  // zero-width: the '{' itself is lexed normally by the block rule

    while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
      lexer->advance(lexer, true);
    }

    if (lexer->lookahead == '{') {
      lexer->result_symbol = OTB_BRACE;
      return true;
    }
  }

  // VALUE_START: zero-width marker emitted only when a value begins on the SAME line. Prevents
  // return / throw statements from binding arguments on new lines.
  if (valid_symbols[VALUE_START]) {
    lexer->mark_end(lexer);

    while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
      lexer->advance(lexer, true);
    }

    bool value_possible = !is_eol(lexer->lookahead) && !is_eof(lexer) &&
                          !strchr(";})],", lexer->lookahead);

    // A leading `.` is a value only as a float (`throw .5`); as member access it needs a
    // preceding object, so e.g. `throw.Bind(e)` is `throw` *referenced* and then indexed.
    if (value_possible && lexer->lookahead == '.') {
      lexer->advance(lexer, false);
      value_possible = is_digit(lexer->lookahead);
    }

    if (value_possible) {
      lexer->result_symbol = VALUE_START;
      return true;
    }
  }

  // Newlines are only allowed to separate an operand from what follows it in
  // continuation-by-enclosure contexts, which we detect based on symbol validity.
  // https://www.autohotkey.com/docs/alpha/Scripts.htm#continuation-expr
  bool enclosed = (valid_symbols[ARRAY_EXPANSION_MARKER] || valid_symbols[EMPTY_ARG]) &&
                  !valid_symbols[EOL];

  // Check for empty arg
  if(valid_symbols[EMPTY_ARG]) {
    lexer->mark_end(lexer);

    if (is_empty_arg(lexer, enclosed)) {
      lexer->result_symbol = EMPTY_ARG;
      return true;
    }

    // is_empty_arg consumed the whitespace, so implicit concatenation can't follow
    hspace_skipped = false;
  }

  if(valid_symbols[IMPLICIT_CONCAT_MARKER]) {
    lexer->mark_end(lexer);

    if(is_implicit_concatenation(lexer, enclosed, hspace_skipped)) {
      lexer->result_symbol = IMPLICIT_CONCAT_MARKER;
      return true;
    }
  }

  // Check for array expansion marker vs multiplication operator.
  // Both are '*' immediately after an expression; we disambiguate by looking ahead:
  // array expansion is always the last thing in an arg list, so '*' must be followed by ')' or ']'.
  if (valid_symbols[ARRAY_EXPANSION_MARKER] && lexer->lookahead == '*') {
    lexer->advance(lexer, false);
    lexer->mark_end(lexer);

    // Skip whitespace and comments to see what follows
    int32_t next = next_code_char(lexer);

    if (next == ')' || next == ']') {
      lexer->result_symbol = ARRAY_EXPANSION_MARKER;
      return true;
    }

    // Not array expansion — it's a multiplication operator.
    // No other external token starts with '*', so return false to let the regular lexer handle it.
    return false;
  }

  if(valid_symbols[CONTINUATION_SECTION_START]) {
    lexer->mark_end(lexer);

    // Captured *before* is_continuation_start runs, because on a CONT_NONE it advances the
    // lexer past the newline
    bool at_line_end = is_last_element(lexer);

    ContinuationResult cont = is_continuation_start(lexer);
    if(cont == CONT_YES) {
      lexer->result_symbol = CONTINUATION_SECTION_START;
      return true;
    }
    if(cont == CONT_PAREN_EXPR) {
      // A leading '(' began a parenthesized expression, not a continuation section. We have
      // already advanced the lexer past that '(', so we must NOT fall through to the
      // function/method-def marker checks below - from the post-'(' position they would misread
      // `(name(params) {` as a function declaration. Returning false discards our advances and
      // lets the internal lexer re-lex the '(' from the token boundary (e.g. so it can begin a
      // v2.1 function-expression IIFE like `(f(y) { ... })(x)`).
      return false;
    }

    // CONT_NONE: no continuation section here. If EOL is valid and the line has ended, the
    // statement ends here.
    if(valid_symbols[EOL] && at_line_end) {
      bool leading_comma = false;

      if(!starts_continuation_line(lexer, &leading_comma)) {
        lexer->result_symbol = EOL;
        return true;
      }

      if(emit_empty_arg_for_continuation(lexer, valid_symbols, leading_comma)) {
        return true;
      }
    }
  }

  if(valid_symbols[CONTINUATION_NEWLINE]) {
    lexer->mark_end(lexer);

    if(scan_continuation_newline(lexer)) {
      lexer->result_symbol = CONTINUATION_NEWLINE;
      return true;
    }
  }

  // Disambiguate hotkey :: from remap :: by looking ahead after "::"
  // A remap is: trigger :: [modifiers] key EOL (single key on same line)
  // A hotkey is: trigger :: body (anything else)
  if (valid_symbols[HOTKEY_DOUBLE_COLON] || valid_symbols[REMAP_DOUBLE_COLON]) {
    if (lexer->lookahead == ':') {
      lexer->advance(lexer, false);
      if (lexer->lookahead == ':') {
        lexer->advance(lexer, false);
        lexer->mark_end(lexer);  // token is just "::"

        // Look ahead to determine if this is a remap or hotkey
        // Skip optional hotkey modifier symbols
        while (is_hotkey_modifier(lexer->lookahead)) {
          lexer->advance(lexer, false);
        }

        // Check what follows to determine if this is a remap destination
        bool found_key = false;

        if (is_identifier_char(lexer->lookahead)) {
          // Word-like key: read identifier and validate against key list
          char key_buf[24] = {0};
          int key_len = skip_identifier(lexer, key_buf, sizeof(key_buf));

          // AltTab commands are hotkey bodies, not remap destinations
          if (is_alttab_command(key_buf)) {
            goto hotkey_colon;
          }

          found_key = is_remap_key(key_buf, key_len);
        } else if (lexer->lookahead == '`') {
          // Backtick escape sequence (e.g., `{ for literal open brace)
          lexer->advance(lexer, false);
          if (!is_eol(lexer->lookahead) && !is_eof(lexer)) {
            lexer->advance(lexer, false);  // consume the escaped char
            found_key = true;
          }
        } else if (!is_eol(lexer->lookahead) && !is_eof(lexer) &&
                   lexer->lookahead != ' ' && lexer->lookahead != '\t' &&
                   lexer->lookahead != '{') {
          // Single non-identifier char key (e.g., }, (, -, .)
          // Excludes { which starts a hotkey body block
          lexer->advance(lexer, false);
          found_key = true;
        }

        if (found_key) {
          // After the key, must be EOL (nothing else on the line)
          skip_horizontal_ws(lexer);
          if (is_eol(lexer->lookahead) || is_eof(lexer) || lexer->lookahead == ';') {
            if (valid_symbols[REMAP_DOUBLE_COLON]) {
              lexer->result_symbol = REMAP_DOUBLE_COLON;
              return true;
            }
          }
        }

        hotkey_colon:
        if (valid_symbols[HOTKEY_DOUBLE_COLON]) {
          lexer->result_symbol = HOTKEY_DOUBLE_COLON;
          return true;
        }
      }
      // Single ":" — not our token, let the regular lexer handle it
      return false;
    }
  }

  if(valid_symbols[EOL]) {
    lexer->mark_end(lexer);

    if(is_last_element(lexer)) {
      // A following line that begins with an expression operator (e.g. `&&` on its own line)
      // continues this line rather than ending it, so the statement does not terminate here.
      bool leading_comma = false;
      if(starts_continuation_line(lexer, &leading_comma)) {
        return emit_empty_arg_for_continuation(lexer, valid_symbols, leading_comma);
      }

      lexer->result_symbol = EOL;
      return true;
    }
  }

  // Block comment is an extra and may appear almost anywhere, including where a hotkey/statement
  // body could begin. It MUST be checked before the declaration-marker lookaheads below: those
  // forward-scan and advance the shared lexer (e.g. is_function_declaration consumes a call's
  // `Name()` and the following newlines while probing for a `{`/`=>`), and on failure leave it
  // parked on a later token. Were the comment checked afterwards, it would resume from that
  // corrupted position and fold the skipped text (e.g. a `MsgBox()` hotkey body) into the comment.
  // We skip leading whitespace (including newlines) ourselves so this doesn't depend on a prior
  // check having advanced past it. skip_whitespace skips (advance=true) rather than consuming, so
  // the leading whitespace isn't folded into the comment token; on a non-comment the lexer is reset
  // when scan() ultimately returns false.
  if (valid_symbols[BLOCK_COMMENT]) {
    skip_whitespace(lexer);
    if (lexer->lookahead == '/' && scan_block_comment(lexer)) {
      lexer->result_symbol = BLOCK_COMMENT;
      return true;
    }
  }

  // Statement-level declaration heads — export declaration, function declaration and method
  // declaration all begin with a leading identifier, so they can be valid simultaneously and
  // must be resolved in a single pass: once we advance past that identifier we cannot rewind,
  // so a fall-through to a second block would scan from a corrupted position.
  //
  // All three emit a zero-width marker anchored here; for export declarations the `export`
  // keyword itself is then lexed normally by the internal lexer.
  // We need to check this last.
  if (valid_symbols[FUNCTION_DEF_MARKER] || valid_symbols[METHOD_DEF_MARKER] ||
      valid_symbols[EXPORT_DEF_MARKER] || valid_symbols[CLASS_DECL_MARKER]) {
    lexer->mark_end(lexer);

    // Class/struct declaration head: `class`/`struct` <ws> <name>. Neither word is reserved, so
    // it is only a declaration when a name follows; `class(...)`/`struct(...)` fall through to the
    // function/method check, and every other use (`class.x`, `struct := 5`, bare `class`) emits
    // nothing so the word lexes as a plain identifier. Like the export path, this must resolve in one
    // pass (reading the word advances the lexer), so it is gated on a cheap first-char test.
    if (valid_symbols[CLASS_DECL_MARKER]) {
      skip_whitespace(lexer);
      if (lexer->lookahead == 'c' || lexer->lookahead == 'C' ||
          lexer->lookahead == 's' || lexer->lookahead == 'S') {
        char w[16];
        skip_identifier(lexer, w, sizeof(w));

        if (strcaseeq_any(w, "class", "struct") &&
            skip_horizontal_ws(lexer) &&
            (is_alpha(lexer->lookahead) || lexer->lookahead == '_')) {
          lexer->result_symbol = CLASS_DECL_MARKER;
          return true;
        }

        // Not a class/struct declaration. The word (e.g. `static`, or a function/method literally
        // named with a c/s word) may still begin a function/method `name(...) { | =>`.
        bool method = !valid_symbols[FUNCTION_DEF_MARKER] && valid_symbols[METHOD_DEF_MARKER];
        if ((valid_symbols[FUNCTION_DEF_MARKER] || valid_symbols[METHOD_DEF_MARKER]) &&
            function_body_follows_after_word(lexer, w, method)) {
          lexer->result_symbol = valid_symbols[FUNCTION_DEF_MARKER]
                                   ? FUNCTION_DEF_MARKER : METHOD_DEF_MARKER;
          return true;
        }

        return false;
      }
    }

    // Only the export path needs to advance past the leading word before the function/method
    // check, so it has to fully resolve the declaration here. We gate it on a cheap first-char
    // test so ordinary declarations (whose name does not start with 'e') reach the untouched
    // function/method check below.
    if (valid_symbols[EXPORT_DEF_MARKER]) {
      skip_whitespace(lexer);
      if (lexer->lookahead == 'e' || lexer->lookahead == 'E') {
        char w[16];
        int wl = skip_identifier(lexer, w, sizeof(w));

        if (wl == 6 && strcaseeq(w, "export") && export_decl_follows(lexer)) {
          lexer->result_symbol = EXPORT_DEF_MARKER;
          return true;
        }

        // The 'e' word is an ordinary name (either not "export", or "export" not beginning a
        // declaration, e.g. a function literally named `export`). The only declaration it can
        // still begin is a function/method definition `name(...) { | =>`. Functions — unlike
        // methods — cannot shadow keywords.
        bool method = !valid_symbols[FUNCTION_DEF_MARKER] && valid_symbols[METHOD_DEF_MARKER];
        if (!(!method && is_keyword(w)) && is_function_body_follows(lexer, false)) {
          lexer->result_symbol = valid_symbols[FUNCTION_DEF_MARKER]
                                   ? FUNCTION_DEF_MARKER : METHOD_DEF_MARKER;
          return true;
        }

        return false;
      }
    }

    if (valid_symbols[FUNCTION_DEF_MARKER] && is_function_declaration(lexer, false)) {
      lexer->result_symbol = FUNCTION_DEF_MARKER;
      return true;
    }

    if (valid_symbols[METHOD_DEF_MARKER] && is_function_declaration(lexer, true)) {
      lexer->result_symbol = METHOD_DEF_MARKER;
      return true;
    }
  }

  return false;
}