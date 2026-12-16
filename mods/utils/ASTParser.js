// AST Parser for YouTube Premium TV, used for finding code patterns

import { parse } from 'acorn';

function walkAST(node, visit) {
    if (!node || typeof node !== 'object') return;
    visit(node);
    for (const key in node) {
        if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
        const child = node[key];
        if (!child || typeof child !== 'object') continue;
        if (Array.isArray(child)) {
            for (let i = 0; i < child.length; i++) {
                const item = child[i];
                if (item && typeof item.type === 'string') {
                    walkAST(item, visit);
                }
            }
        } else if (typeof child.type === 'string') {
            walkAST(child, visit);
        }
    }
}

function parseCode(code) {
    const baseOpts = {
        ecmaVersion: 'latest',
        allowReturnOutsideFunction: true,
        allowImportExportEverywhere: true,
        allowAwaitOutsideFunction: true,
    };

    const attempts = [
        [code, 'script', 0],
        ['(' + code + ')', 'script', 1],
        [code, 'module', 0],
        ['(' + code + ')', 'module', 1],
    ];

    let firstError;
    for (let i = 0; i < attempts.length; i++) {
        const [src, sourceType, wrapOffset] = attempts[i];
        try {
            const ast = parse(src, Object.assign({}, baseOpts, { sourceType }));
            return { ast, wrapOffset };
        } catch (err) {
            if (!firstError) firstError = err;
        }
    }
    throw firstError;
}

// Extract assignment RHS sources and inner returned functions (IIFEs)
export function extractAssignedFunctions(code) {
    const original = code;
    const { ast, wrapOffset } = parseCode(code);
    const out = [];

    walkAST(ast, function (node) {
        if (node.type !== 'AssignmentExpression') return;
        const rhs = node.right;
        if (!rhs || typeof rhs.start !== 'number' || typeof rhs.end !== 'number') return;

        const rhsSrc = original.slice(rhs.start - wrapOffset, rhs.end - wrapOffset);
        let inner = null;

        if (
            rhs.type === 'CallExpression' &&
            rhs.callee &&
            (rhs.callee.type === 'FunctionExpression' || rhs.callee.type === 'ArrowFunctionExpression') &&
            rhs.callee.body
        ) {
            if (rhs.callee.body.type === 'BlockStatement') {
                const stm = rhs.callee.body.body || [];
                for (let i = 0; i < stm.length; i++) {
                    const s = stm[i];
                    if (s.type === 'ReturnStatement' && s.argument && typeof s.argument.start === 'number') {
                        inner = original.slice(s.argument.start - wrapOffset, s.argument.end - wrapOffset);
                        break;
                    }
                }
            } else if (typeof rhs.callee.body.start === 'number') {
                inner = original.slice(rhs.callee.body.start - wrapOffset, rhs.callee.body.end - wrapOffset);
            }
        } else if (rhs.type === 'FunctionExpression' || rhs.type === 'ArrowFunctionExpression') {
            inner = rhsSrc;
        }

        out.push({
            left: node.left && typeof node.left.start === 'number'
                ? original.slice(node.left.start - wrapOffset, node.left.end - wrapOffset)
                : null,
            rhs: rhsSrc,
            returned: inner
        });
    });

    return out;
}
