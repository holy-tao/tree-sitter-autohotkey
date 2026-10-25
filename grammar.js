/**
 * @file Tree-sitter grammar for AHK v2
 * @author Tao Beloney
 * @license Unlicense
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

// Precedence levels (from lowest to highest)
// Based on https://www.autohotkey.com/docs/v2/Variables.htm#operators
const PREC = {
  COMMENT: -30,              // Must be lower than string literals, should be pretty low in general
  COMMA: -20,                // Comma operator (lowest)
  FAT_ARROW_FUNCTION: -10,   // () => expr
  DEFAULT: 0,                // Just for readability
  ASSIGNMENT: 0,             // :=, +=, -=, etc.
  TERNARY: 10,               // ?:
  OR_MAYBE: 20,              // var ?? default
  LOGICAL_OR: 30,            // ||, or
  LOGICAL_AND: 40,           // &&, and
  LOGICAL_NOT: 50,           // not (verbal NOT operator)
  CASE_INSENSITIVE: 60,      // is (type comparison)
  REGEX_MATCH: 70,           // ~=, !~= (regex match)
  INEQUALITY: 80,            // !=, !==
  EQUALITY: 90,              // =, ==
  RELATIONAL: 100,           // <, >, <=, >=
  CONCAT: 110,               // . (with spaces - a.b is member access, a . b is concatenation)
  BITWISE_OR: 120,           // |
  BITWISE_XOR: 130,          // ^
  BITWISE_AND: 140,          // &
  SHIFT: 150,                // <<, >>, >>>
  ADDITIVE: 160,             // +, -
  MULTIPLICATIVE: 170,       // *, /, //
  EXPONENT: 180,             // **
  PREFIX: 190,               // ++, --, unary +, -, !, ~, &
  POSTFIX: 200,              // ++, --
  MAYBE: 210,                // ?
  MEMBER_ACCESS: 220,        // a.b
  DEREFERENCE: 230,          // %expr%
  OVERRIDE: 500,             // item access, call access, etc. override other operator precedences
  KEYWORD: 9999,             // Keywords should match before other identifiers
};

/**
 * Binary operators, as (node, associativity, precedence, operator-token) tuples, kept in
 * exact sync with the hand-written expression rules below. Used to synthesise statement-level
 * "twins" (see `_statement_operation`) whose left operand is constrained to a
 * `_primary_expression`. Per the Expression Statements docs
 * (https://www.autohotkey.com/docs/v2/Language.htm#expression-statements), an operation is a
 * legal statement only when it *starts with* a side-effecting primary (a call, `[]` access,
 * assignment, `++`/`--`, `(`-expression or `%deref%`): `A() || b` is a statement but `a || b`
 * is not. `implicit_concat_operation` and `ternary_expression` have distinct shapes and are
 * twinned by hand rather than from this table.
 *
 * @typedef {{ node: string, assoc: "left" | "right", prec: number, op: (($: any) => RuleOrLiteral) }} StmtBinaryOp
 * @type {StmtBinaryOp[]}
 */
const STMT_BINARY_OPS = [
  {node: 'additive_operation',        assoc: 'left',  prec: PREC.ADDITIVE,         op: () => choice('+', '-')},
  {node: 'multiplicative_operation',  assoc: 'left',  prec: PREC.MULTIPLICATIVE,   op: () => choice('*', '/', '//')},
  {node: 'relational_operation',      assoc: 'left',  prec: PREC.RELATIONAL,       op: () => choice('<', '>', '<=', '>=')},
  {node: 'equality_operation',        assoc: 'left',  prec: PREC.EQUALITY,         op: () => choice('=', '==')},
  {node: 'inequality_operation',      assoc: 'left',  prec: PREC.INEQUALITY,       op: () => choice('!=', '!==')},
  {node: 'regex_match_operation',     assoc: 'left',  prec: PREC.REGEX_MATCH,      op: $ => $.regex_match_operator},
  {node: 'type_check_operation',      assoc: 'left',  prec: PREC.CASE_INSENSITIVE, op: $ => $.is},
  {node: 'logical_and_operation',     assoc: 'left',  prec: PREC.LOGICAL_AND,      op: $ => choice('&&', $.and)},
  {node: 'logical_or_operation',      assoc: 'left',  prec: PREC.LOGICAL_OR,       op: $ => choice('||', $.or)},
  {node: 'bitwise_and_operation',     assoc: 'left',  prec: PREC.BITWISE_AND,      op: () => '&'},
  {node: 'bitwise_xor_operation',     assoc: 'left',  prec: PREC.BITWISE_XOR,      op: () => '^'},
  {node: 'bitwise_or_operation',      assoc: 'left',  prec: PREC.BITWISE_OR,       op: () => '|'},
  {node: 'bitshift_operation',        assoc: 'left',  prec: PREC.SHIFT,            op: $ => $.bitshift_operator},
  {node: 'explicit_concat_operation', assoc: 'left',  prec: PREC.CONCAT,           op: $ => $.concat_operator},
  {node: 'exponent_operation',        assoc: 'right', prec: PREC.EXPONENT,         op: () => '**'},
  {node: 'or_maybe_operation',        assoc: 'left',  prec: PREC.OR_MAYBE,         op: () => '??'},
];

/**
 * NOTE: The closest thing AutoHotkey has to a formal specification is the "Language" doc: https://www.autohotkey.com/docs/v2/Language.htm
 * As the maintainer himself notes, "Gleaning the syntax from the C++ source code is probably futile, as it doesn't
 * use any kind of sane parsing strategy." (https://www.autohotkey.com/boards/viewtopic.php?t=105213)
 *
 * Good luck!
 */
export default grammar({
  name: 'autohotkey',

  word: $ => $.identifier,

  externals: $ => [
    $.optional_marker,
    $._function_def_marker,
    $._method_def_marker,
    $.empty_arg,
    $._implicit_concat_marker,
    $._continuation_section_start,
    $._continuation_newline,
    $._eol,
    $.block_comment,
    $.array_expansion_marker,
    $._hotkey_double_colon,
    $._remap_double_colon,
    $._export_def_marker,
    // Zero-width marker emitted only when the next `{` is on the same line (reached after
    // skipping horizontal whitespace, no intervening newline). Used to enforce the OTB
    // requirement on unenclosed function-expression bodies. See scanner.c.
    $._otb_brace,
    // Zero-width marker emitted only when a value begins on the same line
    $._value_start,
    $._class_decl_marker,
    $.hotkey_and,
    $.hotkey_up,
  ],

  conflicts: $ => [
    [$._single_expression, $._param],
    // `(a?)` is ambiguous between a parenthesized optional_expression and a
    // fat-arrow/function parameter list with an optional param; defer to GLR.
    [$.optional_expression, $.optional_param],
    [$._single_expression, $.default_param],
    [$._single_expression, $.variadic_param],
    [$._single_expression, $.dynamic_identifier],
    [$._single_expression, $._statement_expression],
    [$.member_access, $._member_dynamic_identifier],
    [$.dynamic_identifier],
    [$.break_statement],
    [$.continue_statement],
    [$.object_literal, $.block],
    // A leading name in an expression position may reduce to an expression (becoming a
    // function_call) or be the name of a named function_expression; keep both parses alive
    // until the trailing `{` (or its absence) decides which it is.
    [$._single_expression, $._function_expression_head, $._fat_arrow_function_head],
    [$._switch_clause_body],
    [$.case_clause],
    // class_body and struct_body share `_class_body_members`; the run of same-line typed
    // property declarations (`x: i8, y: i8`) needs GLR to decide where each run ends.
    [$.class_body],
    [$._statement, $.try_statement],
    [$._statement, $.finally_clause],
    [$.default_clause],
  ],

  extras: $ => [
    /\s/,
    $.line_comment,
    $.block_comment,
  ],

  // Supertypes collapse the type unions in node-types.json and give consumers a single handle
  // for a whole category of node instead of an n-way enumeration.
  //
  // `_statement` is not eligible: a supertype must be a pure choice of symbols, and it has
  // `seq(...)` and `prec.dynamic(...)` alternatives. An `expression_statement` wrapper would
  // unblock it.
  //
  // The expression supertypes require `parenthesized_expression` to be visible - a supertype
  // must contribute exactly one visible child, and a hidden paren rule contributes three
  // ('(', the sequence, ')').
  supertypes: $ => [
    $._directive,
    $._literal,
    $._numeric_literal,
    $._single_expression,
    $._primary_expression,
    $._param,
  ],

  rules: {
    source_file: $ => repeat($._top_level_statement),

    _top_level_statement: $ => choice(
      $._statement,
      $.hotstring,
      $.remap,
      $.hotkey,
    ),

    _statement: $ => choice(
      // Directives are allowed anywhere but executed unconditionally
      $._directive,
      $.directive_comment,
      $.function_declaration,
      $.class_declaration,
      $.struct_declaration,
      $.export_declaration,
      // Declarations are statements, not expressions - `static x := 1` may not appear as an
      // operand. See variable_declaration.
      seq($.variable_declaration, $._eol),
      // call_statements only at statement level.
      prec.dynamic(-1, $.call_statement),
      // Trailing `_eol` prevents expression statements from running into the next line.
      seq($._statement_expression, $._eol),
      seq(alias($.top_level_expression_sequence, $.expression_sequence), $._eol),
      // blocks are allowed at the top level, though they don't do anything. The negative
      // dynamic precedence makes a bare block lose to a function_expression when a brace
      // follows an expression on the same line (`cb := worker() { ... }` is a function
      // expression assignment, not an assignment followed by a free-floating block).
      prec.dynamic(-10, $.block),
      $.label,
      $._control_flow_statement,
      $._loop_flow_statement,
    ),

    top_level_expression_sequence: $ => seq(
      // Exactly like expression_sequence, but the first element must be a valid statement
      // expression and no surrounding parentheses are allowed.
      $._statement_expression,
      repeat1(seq(',', $._single_expression)),
    ),

    // NOTE: this is actually more permissive than the AHK interpreter, which doesn't allow block comments inline
    // and requires a space before the ';' to start a line comment. For analysis purposes, this is fine. Feed your
    // script through /validate beforehand to check for overt syntax errors.
    // Precedence must be lower than string literals
    // TODO we could probably parse JSDoc comments
    line_comment: $ => prec(PREC.COMMENT, choice(token(';'), token(/;[^@\r\n][^\r\n]*/))),

    directive_comment: $ => prec(PREC.COMMENT, seq(
      token(';@'),
      field('directive', alias(/[^\r\n\s]*/i, $.directive_identifier)),
      optional(field('arguments', alias(/[^\r\n]*/, $.directive_arguments))),
      $._eol,
    )),

    // A directive comment between the elements of an array or object literal. These can't end
    // with `_eol` - the scanner doesn't emit it in continuation-by-enclosure contexts - so the
    // name and arguments are immediate tokens instead, which keeps them from running onto the
    // next line.
    _enclosed_directive_comment: $ => prec(PREC.COMMENT, seq(
      token(';@'),
      field('directive', alias(token.immediate(/[^\s]*/), $.directive_identifier)),
      optional(field('arguments', alias(token.immediate(/[^\r\n]+/), $.directive_arguments))),
    )),

    //# region General Expressions

    _control_flow_statement: $ => choice(
      $.return_statement,
      $.if_statement,
      $.while_statement,
      $.for_statement,
      $.loop_statement,
      $.switch_statement,
      $.try_statement,
      $.goto_statement,
    ),

    _loop_flow_statement: $ => prec(2, choice(
      $.break_statement,
      $.continue_statement,
    )),

    // "Expression statements" in the docs
    // https://www.autohotkey.com/docs/v2/Language.htm#expression-statements
    _primary_expression: $ => choice(
      $.assignment_operation,
      $.ternary_expression,
      $.prefix_operation,
      $.postfix_operation,
      $.parenthesized_expression,
      $.member_access,
      $.index_access,
      $.continuation_section,
      $.fat_arrow_function,   // these are allowed, though unhelpful
      $.function_expression,  // v2.1: a brace-bodied function defined inside an expression
      $.function_call,        // Only parenthesized calls allowed in expressions
      $.throw_statement,      // in v2.1 throw is a function
    ),

    // An expression usable as a statement
    _statement_expression: $ => choice(
      $._primary_expression,
      $._statement_operation,
    ),

    _statement_operation: $ => choice(
      ...STMT_BINARY_OPS.map(spec => alias($['_stmt_' + spec.node], $[spec.node])),
      alias($._stmt_implicit_concat_operation, $.implicit_concat_operation),
      alias($._stmt_ternary_expression, $.ternary_expression),
    ),

    // Statement-level twin of implicit_concat_operation (distinct shape: marker, no operator field).
    _stmt_implicit_concat_operation: $ => prec.left(PREC.CONCAT, seq(
      field('left', $._statement_expression),
      $._implicit_concat_marker,
      field('right', $._single_expression),
    )),

    // Statement-level twin of ternary_expression (distinct shape: condition/branch fields).
    _stmt_ternary_expression: $ => prec.right(PREC.TERNARY, seq(
      field('condition', $._statement_expression),
      '?',
      field('true_branch', $._single_expression),
      ':',
      field('false_branch', $._single_expression),
    )),

    // Statement-level twins of the STMT_BINARY_OPS operators, aliased back to their
    // expression-rule names in `_statement_operation`. Same precedence/associativity/operator
    // as their expression counterparts; only the left operand is constrained.
    ...Object.fromEntries(STMT_BINARY_OPS.map(spec => [
      '_stmt_' + spec.node,
      $ => (spec.assoc === 'right' ? prec.right : prec.left)(spec.prec, seq(
        field('left', $._statement_expression),
        field('operator', spec.op($)),
        field('right', $._single_expression),
      )),
    ])),

    _single_expression: $ => choice(
      $._pairwise_operation,
      $._literal,
      $.identifier,
      $.dynamic_identifier,
      $._primary_expression,
      $.verbal_not_operation,
      $.dereference_operation,
      $.varref_operation,
      // The maybe operator (?) is a postfix marker on an operand. It is permitted
      // in expression position generally so that optional chains (x?.y) and
      // alpha.29 short-circuiting (f()? as an operand of any operator) compose
      // naturally. Where it is actually legal is contextual; we are permissive.
      $.optional_expression,
    ),

    expression_sequence: $ => prec(PREC.COMMA, seq(
      $._single_expression,
      repeat(seq(',', $._single_expression)),
    )),

    // A `local`/`global`/`static` declaration list: `static a := 1, b := 2, c`. Every name in
    // the list takes the declared scope, so each gets its own declarator rather than the list
    // decaying into an expression_sequence in which only the first name is marked.
    //
    // The list may be empty: a bare `global` or `static` as a function's first line selects
    // assume-global / assume-static mode. A bare `local` is *not* legal ("Unexpected
    // declaration"), nor is either keyword anywhere but the first line - both contextual, so
    // both are permitted here.
    //
    // FIXME some declarations are contextually illegal - you can't delcare local variables in the auto-execute
    // section, for example. We may not be able to detect those with pure grammar rules
    variable_declaration: $ => prec.right(seq(
      field('scope', $.scope_identifier),
      optional(seq(
        $.variable_declarator,
        repeat(seq(',', $.variable_declarator)),
      )),
    )),

    // Not restricted to `:=`: `global w += 1` is legal and means "declare w global, then
    // apply +=" (verified against 2.0.26), so any assignment operator may follow the name.
    variable_declarator: $ => seq(
      field('name', $.identifier),
      optional(seq(
        field('operator', $.assignment_operator),
        field('value', $._single_expression),
      )),
    ),

    ternary_expression: $ => prec.right(PREC.TERNARY, seq(
      field('condition', $._single_expression),
      '?',
      field('true_branch', $._single_expression),
      ':',
      field('false_branch', $._single_expression),
    )),

    //# endregion

    //# region Operators
    assignment_operation: $ => prec.left(PREC.ASSIGNMENT, seq(
      field('left', $._single_expression),
      field('operator', $.assignment_operator),
      field('right', $._single_expression),
    )),

    dereference_operation: $ => prec.left(PREC.DEREFERENCE, seq(
      '%', field('operand', $._single_expression), '%',
    )),

    // Maybe more accurately a "reference operation", since in v2.1 these can produce PropRefs
    // or invoke __ref
    varref_operation: $ => prec.right(PREC.PREFIX + 5, seq(
      '&', field('operand', $._single_expression),
    )),

    // Any expression like left <op> right (e.g. 2 + 2, true != false)
    _pairwise_operation: $ => choice(
      $.additive_operation,
      $.multiplicative_operation,
      $.relational_operation,
      $.equality_operation,
      $.inequality_operation,
      $.regex_match_operation,
      $.type_check_operation,
      $.logical_and_operation,
      $.logical_or_operation,
      $.bitwise_and_operation,
      $.bitwise_xor_operation,
      $.bitwise_or_operation,
      $.bitshift_operation,
      $.explicit_concat_operation,
      $.implicit_concat_operation,
      $.exponent_operation,
      $.or_maybe_operation,
    ),

    implicit_concat_operation: $ => prec.left(PREC.CONCAT, seq(
      field('left', $._single_expression),
      $._implicit_concat_marker,
      field('right', $._single_expression),
    )),

    // Postfix increment/decrement
    postfix_operation: $ => prec.left(PREC.POSTFIX, seq(
      field('operand', choice($.identifier, $.dynamic_identifier, $._primary_expression)),
      field('operator', choice(
        token.immediate('++'),
        token.immediate('--'),
      )),
    )),

    // Prefix increment/decrement and high-precedence unary operators
    prefix_operation: $ => prec.right(PREC.PREFIX, seq(
      field('operator', choice(
        '++', '--',     // prefix increment/decrement
        '!', '~',       // logical NOT, bitwise NOT
        '+', '-',        // unary plus, unary minus
      )),
      field('operand', $._single_expression),
    )),

    // Verbal NOT operator (lower precedence than !)
    verbal_not_operation: $ => prec.right(PREC.LOGICAL_NOT, seq(
      field('operator', $.not),
      field('operand', $._single_expression),
    )),

    additive_operation: $ => prec.left(PREC.ADDITIVE, seq(
      field('left', $._single_expression),
      field('operator', choice('+', '-')),
      field('right', $._single_expression),
    )),

    multiplicative_operation: $ => prec.left(PREC.MULTIPLICATIVE, seq(
      field('left', $._single_expression),
      field('operator', choice('*', '/', '//')),
      field('right', $._single_expression),
    )),

    relational_operation: $ => prec.left(PREC.RELATIONAL, seq(
      field('left', $._single_expression),
      field('operator', choice('<', '>', '<=', '>=')),
      field('right', $._single_expression),
    )),

    equality_operation: $ => prec.left(PREC.EQUALITY, seq(
      field('left', $._single_expression),
      field('operator', choice('=', '==')),
      field('right', $._single_expression),
    )),

    inequality_operation: $ => prec.left(PREC.INEQUALITY, seq(
      field('left', $._single_expression),
      field('operator', choice('!=', '!==')),
      field('right', $._single_expression),
    )),

    regex_match_operation: $ => prec.left(PREC.REGEX_MATCH, seq(
      field('left', $._single_expression),
      field('operator', $.regex_match_operator),
      field('right', $._single_expression),
    )),

    type_check_operation: $ => prec.left(PREC.CASE_INSENSITIVE, seq(
      field('left', $._single_expression),
      field('operator', $.is),
      field('right', $._single_expression),
    )),

    is: $ => kwtok(/is/i),

    // Verbal operators are named nodes, like `is`, so that `field('operator', ...)` survives
    // into node-types.json and highlight queries can capture them. A bare regex token is
    // neither addressable in a query nor reported as a field.
    and: $ => kwtok(/and/i),
    or: $ => kwtok(/or/i),
    not: $ => kwtok(/not/i),

    // Turns out preceding whitespace is totally irrelevant for disambiguating member access
    // from concatenation: `obj .prop` is member access, `obj . prop` is concatenation.
    // (`obj. prop` is a syntax error, and this parses it as concatenation.) The trailing
    // whitespace is part of the token, so the node spans it.
    concat_operator: $ => token(/\.\s+/),

    regex_match_operator: $ => token(prec(200, choice('~=', '!~='))),

    logical_and_operation: $ => prec.left(PREC.LOGICAL_AND, seq(
      field('left', $._single_expression),
      field('operator', choice('&&', $.and)),
      field('right', $._single_expression),
    )),

    logical_or_operation: $ => prec.left(PREC.LOGICAL_OR, seq(
      field('left', $._single_expression),
      field('operator', choice('||', $.or)),
      field('right', $._single_expression),
    )),

    bitwise_and_operation: $ => prec.left(PREC.BITWISE_AND, seq(
      field('left', $._single_expression),
      field('operator', '&'),
      field('right', $._single_expression),
    )),

    bitwise_xor_operation: $ => prec.left(PREC.BITWISE_XOR, seq(
      field('left', $._single_expression),
      field('operator', '^'),
      field('right', $._single_expression),
    )),

    bitwise_or_operation: $ => prec.left(PREC.BITWISE_OR, seq(
      field('left', $._single_expression),
      field('operator', '|'),
      field('right', $._single_expression),
    )),

    bitshift_operation: $ => prec.left(PREC.SHIFT, seq(
      field('left', $._single_expression),
      field('operator', $.bitshift_operator),
      field('right', $._single_expression),
    )),

    explicit_concat_operation: $ => prec.left(PREC.CONCAT, seq(
      field('left', $._single_expression),
      field('operator', $.concat_operator),
      field('right', $._single_expression),
    )),

    exponent_operation: $ => prec.right(PREC.EXPONENT, seq(
      field('left', $._single_expression),
      field('operator', '**'),
      field('right', $._single_expression),
    )),

    // "unset-coalescing"; the docs call this the or-maybe operator so I'm going with that
    or_maybe_operation: $ => prec.left(PREC.OR_MAYBE, seq(
      field('left', $._single_expression),
      field('operator', '??'),
      field('right', $._single_expression),
    )),

    member_access: $ => prec(PREC.MEMBER_ACCESS, seq(
      field('object', $._single_expression),
      '.',
      field('member', choice(
        $.identifier,
        alias($._numeric_property_name, $.identifier),
        $.dereference_operation,
        alias($._member_dynamic_identifier, $.dynamic_identifier),
      )),
    )),

    // A combination of identifiers and derefs, such as `a%b%`
    // Derefs can follow other derefs, like obj.%a%%b%
    // All parts must be contiguous (no whitespace) — `a %b%` is implicit concatenation, not a dynamic identifier
    // Adapted from: https://github.com/Descolada/keysharp/blob/master/Keysharp.Core/Scripting/Parser/Antlr/MainParser.g4#L480
    dynamic_identifier: $ => prec.right(choice(
      seq(
        $.identifier,
        $.dereference_operation,
        repeat(choice(
          $.identifier,
          // Non-leading parts *can* start with a digit, e.g. `%var%2trailingtext`
          alias($._numeric_property_name, $.identifier),
          $.dereference_operation)),
      ),
      seq(
        $.dereference_operation,
        repeat1(choice(
          $.identifier,
          alias($._numeric_property_name, $.identifier),
          $.dereference_operation,
        )),
      ),
    )),

    // Same as dynamic_identifier but with higher precedence for use in member_access,
    // so tree-sitter sees a real GLR conflict instead of resolving via precedence
    _member_dynamic_identifier: $ => prec.dynamic(1, prec.right(PREC.MEMBER_ACCESS, choice(
      seq(
        // Unlike variable names, property names may also *start* with a digit (`obj.2a%k%`)
        choice($.identifier, alias($._numeric_property_name, $.identifier)),
        $.dereference_operation,
        repeat(choice(
          $.identifier,
          alias($._numeric_property_name, $.identifier),
          $.dereference_operation)),
      ),
      seq(
        $.dereference_operation,
        repeat1(choice(
          $.identifier,
          alias($._numeric_property_name, $.identifier),
          $.dereference_operation,
        )),
      ),
    ))),

    // The "maybe" operator: a postfix `?` permitting its operand to be unset.
    // Syntactically it just wraps the immediately-preceding operand; the
    // short-circuit semantics are a runtime concern and are not modelled here.
    // The operand is restricted to the things that can legally precede `?`:
    // a variable, a property/member access, an index access, or a call.
    optional_expression: $ => prec.right(PREC.MAYBE, seq(
      field('operand', choice(
        $.identifier,
        $.member_access,
        $.index_access,
        $.function_call,
        // A parenthesized sub-expression may also be made optional: `(a ?? b)?.c`
        $.parenthesized_expression,
      )),
      $.optional_marker,
    )),

    parenthesized_expression: $ => seq('(', $.expression_sequence, ')'),

    assignment_operator: $ =>
      choice( ':=', '+=', '-=', '*=', '/=', '//=', '.=', '|=', '&=', '^=', '>>=', '<<=', '>>>=', '??='),

    bitshift_operator: $ => choice('<<', '>>', '>>>'),

    arrow: $ => '=>',

    //# endregion

    //# region Function-like

    // Maybe "subscript access", the docs call it index access
    // See https://www.autohotkey.com/docs/v2/Variables.htm#square-brackets
    index_access: $ => prec(PREC.OVERRIDE, seq(
      field('object', $._single_expression),
      token.immediate('['),
      field('arguments', optional($.arg_sequence)),
      ']',
    )),

    // MsgBox("Hello", "Example", "IconI OK")
    // Can be used in expressions
    function_call: $ => prec(PREC.OVERRIDE, seq(
      field('function', $._single_expression),
      token.immediate('('),
      field('arguments', optional($.arg_sequence)),
      ')',
    )),

    // MsgBox "Hello", "Example", "IconI OK"
    // Can only be used as a statement (not in expressions)
    call_statement: $ => prec.right(PREC.OVERRIDE, seq(
      // Only simple identifiers and object members for command-style.
      // `true`/`false` are built-in variables (lexed as boolean_literal), so a bare
      // `false` on a line is a command-style call of that variable - the interpreter
      // parses it as `false()` (a runtime error, but syntactically valid). Bare numeric
      // and string literals, by contrast, are load-time errors ("does not contain a
      // recognized action") and are correctly rejected.
      field('function', choice(
        $.identifier,
        $.member_access,
        $.boolean_literal,
      )),
      field('arguments', optional($.arg_sequence)),
      $._eol,
    )),

    _arg: $ => choice(
      $._single_expression,
      $.empty_arg,
    ),

    arg_sequence: $ => _arg_sequence($, $._arg, ',', $.array_expansion_operation),

    // An arg_sequence that may contain directive comments between its elements; see
    // array_literal.
    _array_element_sequence: $ => _arg_sequence(
      $,
      seq($._arg, repeat($._directive_comments)),
      seq(',', repeat($._directive_comments)),
      seq($.array_expansion_operation, repeat($._directive_comments)),
    ),

    _directive_comments: $ => alias($._enclosed_directive_comment, $.directive_comment),

    // Postfix `*`, which expands an iterable into the enclosing argument list or array
    // literal. array_expansion_marker is produced by the external scanner, which
    // disambiguates it from the multiplication operator by looking ahead for ')' or ']'.
    array_expansion_operation: $ => prec.right(PREC.POSTFIX, seq(
      field('operand', $._single_expression),
      $.array_expansion_marker,
    )),

    //# region Function Declarations
    fat_arrow_function: $ => prec(PREC.FAT_ARROW_FUNCTION, seq(
      $._fat_arrow_function_head,
      $.arrow,
      field('body', $._single_expression),
    )),

    _fat_arrow_function_head: $ => choice(
      // named fat arrow function: `Sum(a, b) => a + b`
      seq(
        field('name', $.identifier),
        field('head', alias($._immediate_function_head, $.function_head)),
      ),
      // anonymous
      field('head', choice(
        $.function_head, // (a, b) => a + b
        $.identifier, // parentheses optional if only one arg, e.g. `a => a + 1`
      )),
    ),


    // v2.1 (alpha.3+): a function defined within an expression. Unlike the statement-level
    // function_declaration, this is markerless — it is disambiguated from a function_call by
    // GLR (a call can never be followed by a `{` in expression position), so the scanner's
    // _function_def_marker is intentionally NOT involved. This keeps `if f() {` parsing as a
    // call plus the if-body block, rather than a function expression as the condition.
    // The name is optional; the body is always a block (the `=>` form is fat_arrow_function).
    //
    // There are two body forms, distinguished by the scanner's _otb_brace marker (emitted only
    // when the `{` is on the same line as the `)`):
    //   - OTB body (`_otb_brace` + block): the AHK "one true brace" form. prec.dynamic(-1) lets
    //     it win over a following standalone block (`cb := f() { ... }` is a function
    //     expression), while still losing to a control-flow body block (`if (x) { }` is a
    //     parenthesized condition plus the if-body, not an anonymous function expression).
    //   - newline body (plain block): the `{` is on a later line. AHK only treats this as a
    //     function body when the function is enclosed in `()`/`[]`/`{}` (no standalone block can
    //     follow there); unenclosed, it is a call plus a separate block. We cannot detect
    //     enclosure, so this form is heavily penalized (prec.dynamic(-20)) — it loses to a
    //     standalone block wherever one can follow (the unenclosed case) but still parses when
    //     nothing competes (the enclosed case).
    function_expression: $ => choice(
      prec.dynamic(-1, seq(
        $._function_expression_head,
        $._otb_brace,
        field('body', $.block),
      )),
      prec.dynamic(-20, seq(
        $._function_expression_head,
        field('body', $.block),
      )),
    ),

    // The name + parameter list shared by both function-expression body forms. The named form's
    // `(` is immediate (`name(...)`, exactly like a function_call) so the two share the same
    // token and GLR can keep both alive until the trailing `{` decides; the anonymous form uses
    // a normal `(` (which may be separated by whitespace).
    _function_expression_head: $ => choice(
      field('head', $.function_head),
      seq(
        field('name', $.identifier),
        field('head', alias($._immediate_function_head, $.function_head)),
      ),
    ),

    // Like function_head but with an immediate `(` so `name(...)` lexes the same as a call.
    _immediate_function_head: $ => seq(
      token.immediate('('),
      optional(choice($.wildcard, $.param_sequence)),
      ')',
    ),

    // FIXME global functions cannot be static (can't be static to the auto-execute section)
    // but methods and nested functions (even nested inside global functions) can.
    // FIXME static is the only valid scope identifier for function declarations, but
    // using an alias makes tree-sitter fail to resolve the conflict between the
    // $scope_identifier $identifier sequence
    function_declaration: $ => seq(
      $._function_def_marker,
      optional(field('scope', $.scope_identifier)),
      field('name', $.identifier),
      field('head', $.function_head),
      field('body', $.function_body),
    ),

    method_declaration: $ => seq(
      $._method_def_marker,
      optional(field('scope', $.scope_identifier)),
      field('name', choice(
        $.identifier,
        alias($._numeric_property_name, $.identifier),
      )),
      field('head', $.function_head),
      field('body', $.function_body),
    ),

    function_body: $ => choice(
      $.block,
      seq('=>', $._single_expression),
    ),

    function_head: $ => seq(
      '(',
      optional(choice($.wildcard, $.param_sequence)),
      ')',
    ),

    // "formal parameter list"
    param_sequence: $ => choice(
      // Just a variadic parameter: (params*)
      $.variadic_param,
      // One or more regular params, optionally followed by a variadic or wildcard: (a, b, rest*)
      seq(
        choice($._param, $.byref_param),
        repeat(seq(',', choice($._param, $.byref_param))),
        optional(choice(
          seq(',', $.variadic_param),
          seq(',', $.wildcard),
        )),
      ),
    ),

    _param: $ => choice(
      $.identifier,
      $.optional_param,
      $.default_param,
    ),

    // A parameter may be marked optional with the maybe operator (name?). Unlike a
    // general optional_expression, a parameter name is only ever a bare identifier.
    // Shares PREC.MAYBE with optional_expression so the reduce/reduce on `(a?)`
    // is a genuine conflict resolved by GLR (see conflicts), not by precedence.
    optional_param: $ => prec.right(PREC.MAYBE, seq(field('name', $.identifier), $.optional_marker)),

    default_param: $ => seq(field('name', $.identifier), $._initializer),

    _initializer: $ => seq(
      field('operator', alias(':=', $.assignment_operator)),
      field('value', $._single_expression)),

    byref_param: $ => seq('&', field('param', $._param)),

    variadic_param: $ => seq(field('name', $.identifier), $.wildcard),

    wildcard: $ => '*',

    //# endregion

    //# region Literals
    _literal: $ => choice(
      $._numeric_literal,
      $.boolean_literal,
      $.multiline_string_literal,
      $.string_literal,
      $.array_literal,
      $.object_literal,
      // Unset legality is contextual but where it is legal we should treat it as a literal
      $.unset,
    ),

    _numeric_literal: $ => choice(
      $.integer_literal,      // ints
      $.float_literal,        // floats
      $.hex_literal,          // hex numbers
    ),

    integer_literal: $ => token(/([0-9]+)/),

    float_literal: $ => choice(
      token(/[0-9]+\.[0-9]+/),                  // standard, leading digit (e.g. 1.5)
      // Leading-dot float. Lower prec than member_access so `obj.5` lexes as member access to property `5`
      token(prec(-1, /\.[0-9]+/)),
      token(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)/),    // scientific notation, incl. e.g 1e-5
    ),

    hex_literal: $ => token(/0[xX][0-9a-fA-F]+/),

    boolean_literal: $ => token(
      prec(PREC.KEYWORD, choice(/true/i, /false/i)),
    ),

    string_literal: $ => choice(
      token(/"([^"`\r\n]|`[^\r\n\t])*"/),
      token(/'([^'`\r\n]|`[^\r\n\t])*'/),
    ),

    // The elements are an arg_sequence rather than an expression_sequence: an array literal
    // takes exactly what an argument list takes, including elided elements (`[1,,3]`) and a
    // trailing array expansion (`[a, rest*]`), neither of which is an expression.
    //
    // Directive comments (`;@region`, `;@Ahk2Exe-IgnoreBegin`) may appear between elements and
    // members. The interpreter treats them as plain line comments, but tooling reads them.
    array_literal: $ => seq(
      '[',
      repeat($._directive_comments),
      field('elements', optional(alias($._array_element_sequence, $.arg_sequence))),
      ']'),

    object_literal: $ => seq(
      '{',
      repeat($._directive_comments),
      optional($._object_literal_member_sequence),
      '}',
    ),

    _object_literal_member_sequence: $ => seq(
      $._object_literal_member,
      repeat(seq(',', repeat($._directive_comments), $._object_literal_member)),
      // like arg sequences, trailing commas allowed and ignored
      optional(seq(',', repeat($._directive_comments))),
    ),

    _object_literal_member: $ => seq($.object_literal_member, repeat($._directive_comments)),

    object_literal_member: $ => seq(
      field('key', choice(
        $.identifier,
        alias($._numeric_property_name, $.identifier),
        $.dynamic_identifier,
        $.dereference_operation,
      )),
      ':',
      field('value', $._single_expression)),

    //# endregion

    identifier: $ => /[a-zA-Z_][a-zA-Z0-9_]*/,

    // AHK allows property and method names, but not variable names, to begin with a digit
    // https://www.autohotkey.com/docs/alpha/Concepts.htm#names
    _numeric_property_name: $ => token(/[0-9][a-zA-Z0-9_]*/),

    // Note: not strictly "modifiers" because declaring one can switch a function into assume-local/global mode
    scope_identifier: $ => token(
      prec(PREC.KEYWORD, choice(
        /static/i,
        /local/i,
        /global/i,
      ))),

    //# region Continuation Sections

    multiline_string_literal: $ => choice(
      $._double_quote_str_multiline,
      $._single_quote_str_multiline,
    ),

    // The interior is deliberately opaque - see _continuation_interior. A line may not begin
    // with ')', which always closes the section; a literal one has to be escaped as `) and so
    // is picked up by the `[^\r\n)]` lead character anyway.
    continuation_section: $ => seq(
      $._continuation_section_start,
      _continuation_interior($, $.continuation_line_sequence, $.continuation_line,
        /[^\r\n)][^\r\n]*/, /[^\r\n;)][^\r\n;]*/),
      token(prec.left(1, ')')),
    ),

    _double_quote_str_multiline: $ => seq(
      '"',
      $._continuation_section_start,
      _continuation_interior($, $.multiline_string_line_sequence, $.multiline_string_line,
        $.anything, /[^\r\n;]+/),
      token(prec.left(1, ')"')),
    ),

    _single_quote_str_multiline: $ => seq(
      '\'',
      $._continuation_section_start,
      _continuation_interior($, $.multiline_string_line_sequence, $.multiline_string_line,
        $.anything, /[^\r\n;]+/),
      token(prec.left(1, ')\'')),
    ),

    _continuation_opt_seq_comments: $ => seq(
      repeat($._continuation_opt_except_comments),
      $.continuation_allow_comments,
      repeat($._continuation_opt_except_comments),
    ),

    _continuation_opt_except_comments: $ => choice(
      $.continuation_join,
      $.continuation_ltrim,
      $.continuation_ltrim_off,
      $.continuation_rtrim_off,
      $.continuation_no_escape,
    ),

    continuation_join: $ => token(prec(PREC.KEYWORD, /join[^\r\n\s]{0,15}/i)),

    continuation_ltrim: $ => token(prec(PREC.KEYWORD, /LTrim/i)),
    continuation_ltrim_off: $ => token(prec(PREC.KEYWORD, /LTrim0/i)),
    continuation_rtrim_off: $ => token(prec(PREC.KEYWORD, /RTrim0/i)),
    continuation_allow_comments: $ => token(prec(PREC.KEYWORD, /Comments|Comment|Com|C/i)),
    continuation_no_escape: $ => token(prec(PREC.KEYWORD, '`')),

    //# endregion

    //# region Control Flow

    // higher precedence than object_literal
    // Separate recursive rule for block bodies (prevents LALR state merging with
    // _switch_clause_body, keeping 'case'/'default' out of block lexer states)
    _block_body: $ => seq($._statement, optional($._block_body)),

    block: $ => seq(
      '{', optional($._block_body), '}',
    ),

    if_statement: $ => prec.right(PREC.DEFAULT, seq(
      $.if,
      field('condition', $._single_expression),
      field('body', choice(
        seq($._eol, $._statement), // bare statement requires newline
        $.block,
      )),
      field('else_block', repeat($.else_statement)),
    )),

    else_statement: $ => prec.right(PREC.DEFAULT+1, seq(
      $.else,
      field('body', choice(
        $.if_statement,
        choice($.block, $._statement),                                    // else ... (with or without braces)
      )),
    )),

    loop_statement: $ => prec.right(seq(
      $.loop,
      optional(field('head', choice(
        $._single_expression,
        choice(
          loop_subcommand($.parse, $._single_expression, 3),
          loop_subcommand($.read, $._single_expression, 2),
          loop_subcommand($.files, $._single_expression, 2),
          loop_subcommand($.reg, $._single_expression, 2),
        ),
      ))),
      field('body', choice(
        // bare statement requires a newline
        seq($._eol, $._statement),
        $.block,
      )),
      // `until` and `else` are mutually exclusive
      optional(choice(
        field('until_block', $.until_statement),
        field('else_block', $.else_statement),
      )),
    )),

    until_statement: $ => seq(
      $.until,
      field('condition', $._single_expression),
    ),

    return_statement: $ => prec.right(PREC.DEFAULT,
      seq(
        $.return,
        optional(seq($._value_start, field('value', $._single_expression))),
      ),
    ),

    while_statement: $ => prec.right(seq(
      $.while,
      field('condition', $._single_expression),
      // A direct block body (rather than routing through $._statement -> $.block) keeps the
      // brace body unpenalized so it wins over reading the condition as an anonymous
      // function_expression whose block would otherwise be taken as the loop body. The bare
      // statement form requires a preceding newline, mirroring loop_statement.
      field('body', choice($.block, seq($._eol, $._statement))),
      optional(field('else_block', $.else_statement)),
    )),

    break_statement: $ => seq(
      $.break,
      field('looplabel', optional($._loop_label)),  // optional label target
    ),

    continue_statement: $ => seq(
      $.continue,
      field('looplabel', optional($._loop_label)),  // optional label target
    ),

    _loop_label: $ => choice(
      $.identifier,
      $.string_literal,
      $.integer_literal,
    ),

    // Throw is a keyword in v2.0 and a built-in function in v2.1, we need to support
    // both semantics.
    throw_statement: $ => prec.right(seq(
      $.throw,
      optional(seq($._value_start, choice(
        seq(
          token.immediate('('),
          field('arguments', optional($.arg_sequence)),
          ')',
        ),
        field('thrown', $._single_expression),
      ))),
    )),

    goto_statement: $ => seq(
      $.goto,
      field('label', $._single_expression),
    ),

    label: $ => prec(-1, seq(
      field('name', $.identifier),
      token.immediate(':'),
    )),

    for_statement: $ => prec.right(PREC.DEFAULT, seq(
      $.for,
      field('head', choice(
        // Parenthesized form: for (var in expr) or for (key, val in expr)
        seq('(', $._for_params, ')'),
        $._for_params,
      )),
      // Direct block body (see while_statement) so the brace body is not penalized against an
      // anonymous function_expression in the iterable; bare statement requires a newline.
      field('body', choice($.block, seq($._eol, $._statement))),
      optional(field('else_block', $.else_statement)),
    )),

    // AHK lets either loop variable be omitted: `for in x`, `for , v in x`,
    // `for k, in x`, and `for , in x` are all legal. Each iterator slot and the
    // separating comma are independently optional.
    _for_params: $ => seq(
      optional(field('iterator', $.identifier)),
      optional(seq(',', optional(field('iterator', $.identifier)))),
      $.in,
      field('iterable', $._single_expression),
    ),

    try_statement: $ => prec.right(PREC.DEFAULT, seq(
      $.try,
      field('body', choice(
        seq(
          choice($.block, $._statement),
          repeat($.catch_clause),
          // FIXME else if is not allowed here
          optional($.else_statement),
          optional($.finally_clause),
        ),
        // try x := 1 / 0
        $._single_expression,
      )),
    )),

    catch_clause: $ => seq(
      $.catch,
      field('head', optional(choice(
        seq('(', $._catch_params, ')'),
        $._catch_params,
      ))),
      field('body', choice(
        $.block,
        seq($._newline, $._statement),
      )),
    ),

    _catch_params: $ => choice(
      seq(
        field('type', $._catch_class_name),
        repeat(seq(',', field('type', $._catch_class_name))),
        optional(seq($.as, field('variable', $.identifier))),
      ),
      seq($.as, field('variable', $.identifier)),
    ),

    // Catch type can be nested, but must resolve at load-time.
    _catch_class_name: $ => choice(
      $.identifier,
      alias($._qualified_property_name, $.member_access),
    ),

    // Unlike catch, finally has no head, so its body statement can sit on the same line as the
    // keyword (`finally x += y`) as well as on the next line. Mirror try's one-liner body.
    finally_clause: $ => seq(
      $.finally,
      field('body', choice(
        $.block,
        $._statement,
      )),
    ),

    // SwitchValue and CaseSense are both optional (`Switch [SwitchValue, CaseSense]`):
    switch_statement: $ => seq(
      $.switch,
      optional(seq(
        field('head', $._single_expression),
        optional(seq(',', field('case_sense', $._single_expression))),
      )),
      field('body', $.switch_body),
    ),

    // prec(1): after `switch`, a `{` always starts the body (never an object literal)
    switch_body: $ => prec(1, seq(
      '{',
      repeat(choice(
        $.case_clause,
        $.default_clause,
      )),
      '}',
    )),

    // Separate recursive rule for switch clause bodies.
    // Using repeat($._statement) here would merge LALR states with block, causing
    // 'case'/'default' keywords to leak into block lexer states and prevent them
    // from being lexed as identifiers in contexts like `return default`.
    _switch_clause_body: $ => seq($._statement, optional($._switch_clause_body)),

    case_clause: $ => seq(
      alias($.identifier, $.case),
      field('value', $._single_expression),
      repeat(seq(',', field('value', $._single_expression))),  // multiple values
      token(':'),
      field('body', optional($._switch_clause_body)),
    ),

    default_clause: $ => seq(
      $.default,
      token(':'),
      field('body', optional($._switch_clause_body)),
    ),

    // Control flow keywords
    if: $ => kwtok(/if/i),
    else: $ => kwtok(/else/i),
    while: $ => kwtok(/while/i),
    for: $ => kwtok(/for/i),
    in: $ => kwtok(/in/i),
    loop: $ => kwtok(/loop/i),
    until: $ => kwtok(/until/i),
    try: $ => kwtok(/try/i),
    catch: $ => kwtok(/catch/i),
    finally: $ => kwtok(/finally/i),
    return: $ => kwtok(/return/i),
    throw: $ => kwtok(/throw/i),
    goto: $ => kwtok(/goto/i),
    break: $ => kwtok(/break/i),
    continue: $ => kwtok(/continue/i),
    as: $ => kwtok(/as/i),
    export: $ => kwtok(/Export/i),
    global: $ => kwtok(/global/i),
    switch: $ => kwtok(/switch/i),
    case: $ => kwtok(/case/i),
    default: $ => kwtok(/default/i),
    parse: $ => kwtok(/parse/i),
    read: $ => kwtok(/read/i),
    files: $ => kwtok(/files/i),
    reg: $ => kwtok(/reg/i),

    //# endregion

    //# region Classes

    class_declaration: $ => seq(
      $._class_decl_marker,
      $.class,
      field('name', $.identifier),
      optional(seq(
        $.extends,
        field('superclass', choice($.identifier, $.member_access)),
      )),
      field('body', $.class_body),
    ),

    class_body: $ => seq('{', _class_body_members($), '}'),

    property_declaration: $ => seq(
      optional(field('scope', $.scope_identifier)),
      choice(
        // Accessor forms, which declare exactly one property.
        seq(
          field('name', $._property_name),
          // Unlike function_head, the brackets may not be empty ("Empty [] not permitted"),
          // but they may hold a lone anonymous variadic marker (`__Item[*]`).
          field('head', optional(seq('[', choice($.wildcard, $.param_sequence), ']'))),
          field('body', choice(
            // getter-only shorthand: prop => 42
            seq('=>', alias($._single_expression, $.getter)),
            $.property_declaration_block,
          )),
        ),
        // Initializer-list form. One declarator per name, so that `static a := 1, b := 2`
        // yields a name/value pair per property rather than repeating both fields on the
        // declaration itself.
        seq(
          alias($._first_property_declarator, $.property_declarator),
          repeat(seq(',', $.property_declarator)),
        ),
      ),
    ),

    // Only the *first* declarator is required to be initialized, and only it can have a
    // scope keyword
    _first_property_declarator: $ => seq(
      field('name', choice($._property_name, alias($.scope_identifier, $.identifier))),
      field('initializer', $._initializer),
    ),

    property_declarator: $ => seq(
      field('name', $._property_name),
      field('initializer', optional($._initializer)),
    ),

    _property_name: $ => choice(
      $.identifier,
      alias($._numeric_property_name, $.identifier), // property names may begin with a digit
      alias($._qualified_property_name, $.member_access),
    ),

    // A dotted chain of literal identifiers (`x.y`, `Prototype.sharedValue`,
    // `a.b.c`) used as a property-declaration target or a `catch` class name. Must be
    // literal identifiers, so far narrower scope than a typical member_acess
    _qualified_property_name: $ => prec.left(PREC.MEMBER_ACCESS, seq(
      field('object', choice(
        $.identifier,
        alias($._qualified_property_name, $.member_access),
      )),
      '.',
      field('member', choice(
        $.identifier,
        alias($._numeric_property_name, $.identifier),
      )),
    )),

    // Interestingly, property bodies are allowed to be empty, the interpreter just skips them
    property_declaration_block: $ => seq(
      '{',
      optional(choice(
        seq(field('getter', $.getter), field('setter', optional($.setter))),
        seq(field('setter', $.setter), field('getter', optional($.getter))),
      )),
      '}',
    ),

    getter: $ => seq($.get, field('body', $.function_body)),
    setter: $ => seq($.set, field('body', $.function_body)),

    // class-related keywords
    class: $ => kwtok(/class/i),
    extends: $ => kwtok(/extends/i),
    get: $ => kwtok(/get/i),
    set: $ => kwtok(/set/i),

    //# endregion

    unset: $ => kwtok(/unset/i),

    // Reserved keyword (not currently used as operator in v2, but reserved)
    _contains: $ => kwtok(/contains/i),

    // #region Structs
    // ...which are special classes that can have typed properties

    struct: $ => kwtok(/struct/i),

    struct_declaration: $ => seq(
      $._class_decl_marker,
      $.struct,
      field('name', $.identifier),
      optional(seq(
        $.extends,
        field('superclass', choice($.identifier, $.member_access)),
      )),
      field('body', $.struct_body),
    ),

    struct_body: $ => seq('{', _class_body_members($), '}'),

    typed_property_declaration: $ => prec.right(seq(
      field('name', choice(
        $.identifier,
        alias($._numeric_property_name, $.identifier),
      )),
      ':',
      field('type', $.type_specifier),
      optional($._initializer),
    )),

    // Docs say that type specifiers have very specific rules but I think they're outdated, integer literals don't
    // work in alpha.30. General idea is that it must be an expression evaluating to a Class that fulfils certain
    // properties (basically, is a struct), with caveats. No top-level dereference operations, for example.
    // https://www.autohotkey.com/docs/alpha/Structs.htm#type-specs
    type_specifier: $ => prec(10, choice(
      $.identifier,
      $.integer_literal,
      // An exact class name (`Example.Ptr`), an array type (`Int8[]`), or a function call
      // optionally followed by property/method calls.
      $.member_access,
      $.index_access,
      $.function_call,
      seq('(', $.expression_sequence, ')'),
    )),

    // #endregion Structs

    // #region Exports

    // https://www.autohotkey.com/docs/alpha/lib/Export.htm
    // `export [default] <function|class|struct definition>` or `export global <var list>`.
    // Only global names can be exported; a method cannot be exported (only its class/struct),
    // which falls out naturally because export is a statement-level construct and
    // method_declaration only appears inside class/struct bodies.
    // Backward-compat caveats from the docs (export remains usable as an ordinary name):
    //   - `export MyVar`     is a call statement, not an export (global keyword required)
    //   - `export fn() => 1` is a call to a user "export" function (fat-arrow excluded)
    export_declaration: $ => seq(
      $._export_def_marker,
      $.export,
      choice(
        seq(
          optional($.default),
          field('declaration', choice(
            $.function_declaration,
            $.class_declaration,
            $.struct_declaration,
          )),
        ),
        seq(
          // Note this isn't actually a scope identifier, just required for the interpreter
          // to distinguish between `export` as an export and `export` as a function name
          $.global,
          // The same declarator node an ordinary declaration list uses. `export_declaration`
          // is itself the declaration here, so the declarators hang off it directly rather
          // than off a nested variable_declaration - which would need a `scope` field holding
          // the `global` keyword node rather than a `scope_identifier`.
          $.variable_declarator,
          repeat(seq(',', $.variable_declarator)),
        ),
      ),
    ),

    // #endregion Exports

    //# region Directives

    // Directives - note that these tend to have very specific requirements for their parameters
    // when they exist. Read the docs carefully

    // #Include, #HotIf, etc
    _directive: $ => choice(
      $.clipboard_timeout_directive,
      $.dll_load_directive,
      $.error_stdout_directive,
      $.requires_directive,
      $.hotif_directive,
      $.hotif_timeout_directive,
      $.hotstring_directive,
      $.import_directive,
      $.include_directive,
      $.include_again_directive,
      $.input_level_directive,
      $.use_hook_directive,
      $.module_directive,
      $.max_threads_directive,
      $.max_threads_per_hotkey_directive,
      $.max_threads_buffer_directive,
      $.no_tray_icon_directive,
      $.single_instance_directive,
      $.struct_pack_directive,
      $.warn_directive,
    ),

    clipboard_timeout_directive: $ => seq(
      directive_name($, /#ClipboardTimeout/i),
      field('timeout', $.integer_literal),
    ),

    dll_load_directive: $ => seq(
      directive_name($, /#DllLoad/i),
      optional(field('file', $.file_or_dir_name)),
      $._eol,
    ),

    // https://www.autohotkey.com/docs/v2/lib/FileEncoding.htm
    error_stdout_directive: $ => seq(
      directive_name($, /#ErrorStdOut/i),
      optional(field('encoding', alias(kwtok(/['"]?(utf-8(-raw)?|utf-16(-raw)?|cp\d+|\d+)['"]?/i), $.encoding_identifier))),
      $._eol,
    ),

    requires_directive: $ => prec.right(seq(
      directive_name($, /#Requires/i),
      field('requirement', $.requirement),
      repeat(field('version', $.version_requirement)),
      optional(field('bitness', $.bitness)),
      $._eol,
    )),

    // This must be "AutoHotkey", but if we later support e.g. KeySharp, it'd be allowed here
    requirement: $ => kwtok(/AutoHotkey/i),

    hotif_directive: $ => prec.right(seq(
      directive_name($, /#Hotif/i),
      optional(field('expression', $._single_expression)),
      $._eol,
    )),

    hotif_timeout_directive: $ => seq(
      directive_name($, /#HotifTimeout/i),
      field('timeout', $.integer_literal),
      $._eol,
    ),

    hotstring_directive: $ => seq(
      directive_name($, /#Hotstring/i),
      choice(
        alias(kwtok(/NoMouse/i), $.hotstring_no_mouse),
        seq(
          kwtok(/EndChars/i),
          field('end_chars', alias(token(/[^\s]{1,100}/), $.hotstring_end_chars)),
        ),
        field('options', alias(repeat1(choice($._hotstring_modifier, $.hotstring_execute)), $.hotstring_option_sequence)),
      ),
      $._eol,
    ),

    // https://www.autohotkey.com/docs/alpha/lib/_Import.htm
    import_directive: $ => prec.right(seq(
      directive_name($, /#Import/i),
      optional($.export),
      field('module', choice(
        $.identifier,
        $.string_literal,
      )),
      optional(seq(
        $.as,
        field('alias', $.identifier),
      )),
      field('name', optional(seq(
        '{',
        // Note strictly speaking, wildcard is only legal once in an import list
        repeat1(seq(choice($.export_name, $.wildcard), optional(','))),
        '}',
      ))),
      $._eol,
    )),

    export_name: $ => seq(
      field('export', $.identifier),
      optional(seq(
        $.as,
        field('alias', $.identifier),
      )),
    ),

    include_directive: $ => prec.left(seq(
      directive_name($, /#Include/i),
      optional(field('ignore_failure', $.include_ignore_failure)),
      field('path', choice(
        $.file_or_dir_name,
        $.lib_name,
      )),
      $._eol,
    )),

    include_again_directive: $ => prec.left(seq(
      directive_name($, /#IncludeAgain/i),
      optional(field('ignore_failure', $.include_ignore_failure)),
      field('path', choice(
        $.file_or_dir_name,
        $.lib_name,
      )),
      $._eol,
    )),

    input_level_directive: $ => seq(
      directive_name($, /#InputLevel/i),
      field('level', $.integer_literal),
      $._eol,
    ),

    module_directive: $ => seq(directive_name($, /#Module/i), field('name', $.identifier), $._eol),

    use_hook_directive: $ => seq(
      directive_name($, /#UseHook/i),
      field('value', choice(
        $.boolean_literal,
        alias(choice(token('0'), token('1')), $.integer_literal),
      )),
      $._eol,
    ),

    max_threads_directive: $ => seq(
      directive_name($, /#MaxThreads/i),
      field('value', $.integer_literal),
      $._eol,
    ),

    max_threads_per_hotkey_directive: $ => seq(
      directive_name($, /#MaxThreadsPerHotkey/i),
      field('value', $.integer_literal),
      $._eol,
    ),

    max_threads_buffer_directive: $ => seq(
      directive_name($, /#MaxThreadsBuffer/i),
      optional(field('value', choice(
        $.boolean_literal,
        alias(choice(token('0'), token('1')), $.integer_literal),
      ))),
      $._eol,
    ),

    no_tray_icon_directive: $ => seq(
      directive_name($, /#NoTrayIcon/i),
      $._eol,
    ),

    single_instance_directive: $ => seq(
      directive_name($, /#SingleInstance/i),
      optional(field('mode', alias(kwtok(/Force|Ignore|Prompt|Off/i), $.single_instance_mode))),
      $._eol,
    ),

    struct_pack_directive: $ => seq(
      directive_name($, /#StructPack/i),
      optional(field('pack', alias(/0|1|2|4|8/, $.integer_literal))),
      $._eol,
    ),

    warn_directive: $ => seq(
      directive_name($, /#Warn/i),
      optional(seq(
        field('type', $.warning_type),
        optional(seq(',', field('mode', $.warning_mode))),
      )),
      $._eol,
    ),

    warning_type: $ => kwtok(/VarUnset|LocalSameAsGlobal|Unreachable|All/i),
    warning_mode: $ => kwtok(/MsgBox|StdOut|OutputDebug|Off/i),
    version_requirement: $ => kwtok(/(|<=|>=|>|<)?[vV]?[^\r\n\t ]+[\+]?/i),

    include_ignore_failure: $ => token(prec.right(PREC.KEYWORD, '*i')),
    file_or_dir_name: $ => token(prec.right(PREC.KEYWORD, /['"]?[^\r\n\s<>\*\?"]+[^\r\n<>\*\?"]*[^\r\n<>\*\?"]*['"]?/i)),
    lib_name: $ => token(prec.right(PREC.KEYWORD, /['"]?<[^\r\n\s<>\*\?"]+[^\r\n<>\*\?"]*[^\r\n<>\*\?"]*>['"]?/i)),

    bitness: $ => token(prec(PREC.KEYWORD + 1, /32-bit|64-bit/i)),

    //# endregion

    //# region Hotstrings
    // See: https://www.autohotkey.com/docs/v2/Hotstrings.htm
    // See also KeySharp's ANTLR grammmar: https://github.com/Descolada/keysharp/blob/master/Keysharp.Core/Scripting/Parser/Antlr/MainLexer.g4#L60
    hotstring: $ => choice(
      $._replacement_hotstring,
      $._exec_hotstring,
    ),

    _replacement_hotstring: $ => prec.right(seq(
      ':',
      field('modifiers', alias(repeat($._hotstring_modifier), $.hotstring_option_sequence)),
      token.immediate(':'),
      field('trigger', $.hotstring_trigger),
      token.immediate('::'),
      field('body', optional(choice(
        // blocks and function declarations are allowed, but calls can't be on the same line
        $.block,
        $.function_declaration,
        $.hotstring_replacement,
      ))),
    )),

    _exec_hotstring: $ => prec.right(seq(
      ':',
      field('modifiers', alias($._hotstring_opt_seq_exec, $.hotstring_option_sequence)),
      ikwtok(':'),
      field('trigger', $.hotstring_trigger),
      ikwtok('::'),
      field('body', optional(choice(
        // Can't have literal replacements, can have a statement on the same line.
        $.block,
        seq($._single_expression, $._eol),
        seq(alias($.top_level_expression_sequence, $.expression_sequence), $._eol),
        // `#a::global w += 1, h += 2` - a declaration list is a legal same-line body
        seq($.variable_declaration, $._eol),
        $.function_declaration,
        $.call_statement,
      ))),
    )),

    _double_colon: $ => token('::'),

    // Used in hotstrings - can match any non-whitespace, non-colon characters
    hotstring_trigger: $ => token(/[^\s:]+/),

    hotstring_replacement: $ => token.immediate(prec(1, /[^\n]+/)),  // Rest of line as text replacement (one or more, excludes newline)

    _hotstring_opt_seq_no_exec: $ => repeat($._hotstring_modifier),
    _hotstring_opt_seq_exec: $ => seq(
      repeat($._hotstring_modifier),
      $.hotstring_execute,
      repeat($._hotstring_modifier),
    ),

    _hotstring_modifier: $ => choice(
      $.hotstring_asterisk,
      $.hotstring_question,
      $.hotstring_backspace,
      $.hotstring_case_sensitive,
      $.hotstring_case_conform,
      $.hotstring_key_delay,
      $.hotstring_omit_ending,
      $.hotstring_priority,
      $.hotstring_raw,
      $.hotstring_suspend,
      $.hotstring_send_mode,
      $.hotstring_text_mode,
      $.hotstring_reset,
      // hotstring_space handled separately as its own hotstring pattern
    ),

    // Boolean-style options with optional '0' suffix
    hotstring_asterisk: $ => token(seq('*', optional('0'))),
    hotstring_question: $ => token(seq('?', optional('0'))),
    hotstring_backspace: $ => token(seq(/b/i, optional('0'))),
    hotstring_case_sensitive: $ => token(seq(/c/i, optional('0'))),
    hotstring_omit_ending: $ => token(seq(/o/i, optional('0'))),
    hotstring_raw: $ => token(seq(/r/i, optional('0'))),
    hotstring_suspend: $ => token(seq(/s/i, optional('0'))),
    hotstring_text_mode: $ => token(seq(/t/i, optional('0'))),
    hotstring_reset: $ => token(seq(/z/i, optional('0'))),

    // Options without '0' suffix
    hotstring_execute: $ => token(/x/i),
    hotstring_case_conform: $ => token(seq(/c/i, '1')),  // C1 only
    hotstring_space: $ => token(prec(-10, ' ')),  // Very low precedence to avoid conflicts

    // Send mode options (mutually exclusive but grammar accepts all)
    hotstring_send_mode: $ => token(choice(
      /si/i,
      /sp/i,
      /se/i,
    )),

    // Parameterized options with numeric arguments
    // Kn - key delay (can be negative with optional spaces)
    hotstring_key_delay: $ => token(seq(
      /[kK]/,
      optional(repeat(/[ \t]/)),
      optional('-'),
      optional(repeat(/[ \t]/)),
      /[0-9]+/,
    )),

    // Pn - thread priority
    hotstring_priority: $ => token(/[pP][0-9]+/),

    //# endregion

    //# region Hotkeys
    // See https://www.autohotkey.com/docs/v2/Hotkeys.htm

    // Higher precedence than label to ensure :: is recognized before :
    // Using identifier here allows tree-sitter to resolve conflicts automatically
    hotkey: $ => prec.right(PREC.OVERRIDE, seq(
      field('trigger', $.hotkey_trigger),
      $._hotkey_double_colon,
      field('body', optional(choice(
        seq($._single_expression, $._eol),
        seq(alias($.top_level_expression_sequence, $.expression_sequence), $._eol),
        // `#a::global w += 1, h += 2` - a declaration list is a legal same-line body
        seq($.variable_declaration, $._eol),
        $.function_declaration,
        $.block,
        $._hotkey_alttabcommand,
        $.call_statement,
      ))),
    )),

    // Remaps are effectively preprocessor directives, so they beat everything in precedence. Even
    // if you have a function shadowing a remapped key, the remap wins.
    // See: https://www.autohotkey.com/docs/v2/misc/Remap.htm
    remap: $ => prec(PREC.OVERRIDE, seq(
      field('origin', $.remap_origin),
      $._remap_double_colon,
      field('destination', $.remap_destination),
      $._eol,
    )),

    hotkey_trigger: $ => prec.right(PREC.KEYWORD, seq(
      seq(
        repeat($._hotkey_meta_modifier),
        $._hotkey_trigger_identifier,
        optional($.hotkey_up),
      ),
      optional(repeat(seq(
        $.hotkey_and,
        $.hotkey_trigger,
      ))),
    )),

    // Remap trigger: like hotkey_trigger but modifier chars (^, !, #, +, <, >)
    // can also be literal keys. e.g., ^::a remaps caret key to a.
    // No combinator (& ) or up modifier since remaps are single keys.
    remap_origin: $ => prec.right(PREC.KEYWORD, seq(
      repeat($._hotkey_meta_modifier),
      $._remap_origin_key,
    )),

    _remap_origin_key: $ => prec.right(choice(
      // modifier(s) + key
      seq(
        repeat1($._hotkey_modifier),
        choice(
          alias(token('{'), $.key_identifier),
          alias(token(/\S/), $.key_identifier),
          alias($.integer_literal, $.key_identifier),
          alias($.identifier, $.key_identifier),
        ),
      ),
      // key only (including modifier chars as literal keys)
      choice(
        alias(token('{'), $.key_identifier),
        alias(token(/\S/), $.key_identifier),
        alias($.integer_literal, $.key_identifier),
        alias($.identifier, $.key_identifier),
        alias($.hotkey_win, $.key_identifier),
        alias($.hotkey_alt, $.key_identifier),
        alias($.hotkey_ctrl, $.key_identifier),
        alias($.hotkey_shift, $.key_identifier),
        alias($.hotkey_left, $.key_identifier),
        alias($.hotkey_right, $.key_identifier),
      ),
    )),

    // Similar to hotkey trigger except only a single key is allowed
    remap_destination: $ => prec.right(PREC.KEYWORD, choice(
      $._hotkey_trigger_identifier,
      alias(token('`{'), $.key_identifier),   // Open braces must be escaped as remap targets
    )),

    // special modifiers must precede all others and are invalid in some cases
    _hotkey_meta_modifier: $ => choice(
      $.hotkey_nonblocking,
      $.hotkey_usehook,
    ),

    // "regular" modifiers like ctrl, win, etc.
    _hotkey_modifier: $ => choice(
      $.hotkey_win,
      $.hotkey_alt,
      $.hotkey_ctrl,
      $.hotkey_shift,
      $.hotkey_left,
      $.hotkey_right,
    ),

    _hotkey_trigger_identifier: $ => prec.right(choice(
      // modifier(s) only - must be at least one
      repeat1($._hotkey_modifier),
      seq(
        // optional modifier(s) + key
        repeat($._hotkey_modifier),
        choice(
          alias(token('{'), $.key_identifier),        // force conflict resolution w/blocks
          alias(token(/\S/), $.key_identifier),       // single non-word chars (}, ), etc.)
          alias($.integer_literal, $.key_identifier), // digit keys (0-9)
          alias($.identifier, $.key_identifier),       // word-like keys (letters, named keys)
        ),
      ),
    )),

    hotkey_win: $ => token('#'),
    hotkey_alt: $ => token('!'),
    hotkey_ctrl: $ => token('^'),
    hotkey_shift: $ => token('+'),
    hotkey_left: $ => token('<'),
    hotkey_right: $ => token('>'),
    // Match before bitwise NOT operator ("~")
    hotkey_nonblocking: $ => token(prec.right(PREC.PREFIX, '~')),
    hotkey_usehook: $ => token('$'),

    // These are only valid as hotkey operations and must immediately follow the double-colon
    // See: https://www.autohotkey.com/docs/v2/Hotkeys.htm#alttab
    _hotkey_alttabcommand: $ => choice(
      $.hotkey_alttab,
      $.hotkey_shiftalttab,
      $.hotkey_alttabmenu,
      $.hotkey_alttabandmenu,
      $.hotkey_alttabmenudismiss,
    ),

    hotkey_alttab: $ => token.immediate(prec(PREC.KEYWORD, /AltTab/i)),
    hotkey_shiftalttab: $ => token.immediate(prec(PREC.KEYWORD, /ShiftAltTab/i)),
    hotkey_alttabmenu: $ => token.immediate(prec(PREC.KEYWORD, /AltTabMenu/i)),
    hotkey_alttabandmenu: $ => token.immediate(prec(PREC.KEYWORD, /AltTabAndMenu/i)),
    hotkey_alttabmenudismiss: $ => token.immediate(prec(PREC.KEYWORD, /AltTabMenuDismiss/i)),

    //# endregion

    // Matches anything (up to a newline)
    anything: $ => /[^\r\n]*/,

    _newline: $ => '\n',
  },
});

/**
 * @param {RuleOrLiteral} pattern
 */
function kwtok(pattern) {
  return token(prec(PREC.KEYWORD, pattern));
}

/**
 * An argument list: `arg (sep arg)*` with an optional trailing separator, where only the last
 * argument may be expanded.
 *
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} arg        a single argument
 * @param {RuleOrLiteral} sep        the separator between arguments
 * @param {RuleOrLiteral} expansion  an expanded (`args*`) final argument
 */
function _arg_sequence($, arg, sep, expansion) {
  return prec.right(choice(
    // Args without expansion
    seq(
      arg,
      repeat(seq(sep, arg)),
      /**
       * A trailing comma is allowed but ignored - you can test this
       *    Function(params*) => MsgBox(params.length)
       *    Function(1,) ; "1"
       */
      optional(sep),
    ),
    // Only the *last* argument may be expanded, hence the separate alternatives rather
    // than admitting array_expansion_operation as an ordinary `_arg`. They share the
    // `_arg (',' _arg)*` prefix with the branch above so that LALR can defer the decision
    // to the marker itself.
    // Single arg with expansion
    expansion,
    // Multiple args with last one having expansion
    seq(
      arg,
      repeat(seq(sep, arg)),
      sep,
      expansion,
    ),
  ));
}

/**
 * A specialized `Loop` sub-command (`Reg`/`Files`/`Read`/`Parse`) followed by up
 * to `count` comma-separated arguments.
 *
 * @param {RuleOrLiteral} keyword  the sub-command rule (`$.reg`, `$.files`, ...)
 * @param {Rule} expr              the argument rule (`$._single_expression`)
 * @param {number} count           maximum number of arguments the sub-command takes
 */
function loop_subcommand(keyword, expr, count) {
  return prec(1, seq(
    keyword,
    optional(','),
    optional(expr),
    ...Array.from({length: count - 1}, () => optional(seq(',', optional(expr)))),
  ));
}

/**
 * The members shared by `class_body` and `struct_body` (classes can have typed
 * properties).
 *
 * @param {GrammarSymbols<string>} $
 */
function _class_body_members($) {
  return repeat(choice(
    $.directive_comment,
    $._directive,
    $.method_declaration,
    $.class_declaration,
    $.struct_declaration,
    $.property_declaration,
    // Multiple typed properties can be declared on one line
    repeat1(seq($.typed_property_declaration, optional(','))),
  ));
}

/**
 * The interior of a continuation section, shared by the string (`"` ... `)"`) and non-string
 * (`(` ... `)`) forms: the options that follow the opening parenthesis, then a run of opaque
 * lines.
 *
 * Lines themselves aren't parsed, continuation sections are basically preprocessor macros. We
 * treat them as opaque, but do handle comments if the comments continuation option is present.
 *
 * !BUG whitespace to the left of a comment is not trimmed - can result in extra nodes for
 * !    comments on lines without preceding text
 *
 * @param {GrammarSymbols<string>} $
 * @param {SymbolRule<string>} seqNode the `*_line_sequence` node the run of lines is aliased to
 * @param {SymbolRule<string>} lineNode the `*_line` node each individual line is aliased to
 * @param {RuleOrLiteral} line matches one line when comments are *not* allowed
 * @param {RuleOrLiteral} lineToComment matches one line when they are (i.e. stops at `;`)
 */
function _continuation_interior($, seqNode, lineNode, line, lineToComment) {
  /** @param {RuleOrLiteral} pattern */
  const lines = pattern => optional(alias(repeat1(seq(
    optional(alias(pattern, lineNode)),
    $._continuation_newline,
  )), seqNode));

  return choice(
    seq(
      alias($._continuation_opt_seq_comments, $.continuation_option_sequence),
      $._continuation_newline,
      lines(lineToComment),
    ),
    seq(
      alias(repeat($._continuation_opt_except_comments), $.continuation_option_sequence),
      $._continuation_newline,
      lines(line),
    ),
  );
}

/**
 * The leading `#Word` of a directive, exposed as a named `directive_name` node
 * (under a `directive` field) so syntax-highlighting queries can capture it -
 * a bare regex token is not addressable in queries. `$` is passed in because
 * the alias target references a grammar symbol.
 *
 * @param {GrammarSymbols<string>} $
 * @param {RegExp} pattern
 */
function directive_name($, pattern) {
  return field('directive', alias(kwtok(pattern), $.directive_name));
}

/**
 * Alias for `token.immediate(prec(PREC.KEYWORD, pattern))`
 *
 * @param {RuleOrLiteral} pattern
 */
function ikwtok(pattern) {
  return token.immediate(prec(PREC.KEYWORD, pattern));
}

