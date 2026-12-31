const ROUTE_WRAPPERS = new Set([
  'withApiMiddleware',
  'createValidatedRoute',
  'createAdminBroadcastRoute',
]);

function isTestFilePath(filename) {
  if (!filename) return false;
  const normalized = filename.replace(/\\/g, '/');
  return (
    normalized.includes('/__tests__/') ||
    normalized.includes('/__mocks__/') ||
    /\.(test|spec)\.[jt]sx?$/.test(normalized)
  );
}

function isSharedApiHelperPath(filename) {
  if (!filename) return false;
  const normalized = filename.replace(/\\/g, '/');
  const inApiDir =
    /(^|\/)src\/app\/api\/.+\.[jt]sx?$/.test(normalized) ||
    /(^|\/)src\/features\/[^/]+\/api\/.+\.[jt]sx?$/.test(normalized);
  if (!inApiDir) return false;
  const basename = normalized.slice(normalized.lastIndexOf('/') + 1);
  return !/^route\.[jt]sx?$/.test(basename);
}

function hasPreserveResponseBodyTrue(optionsNode) {
  if (!optionsNode || optionsNode.type !== 'ObjectExpression') {
    return false;
  }
  return optionsNode.properties.some(
    (prop) =>
      prop.type === 'Property' &&
      !prop.computed &&
      ((prop.key.type === 'Identifier' && prop.key.name === 'preserveResponseBody') ||
        (prop.key.type === 'Literal' && prop.key.value === 'preserveResponseBody')) &&
      prop.value.type === 'Literal' &&
      prop.value.value === true
  );
}

function isAlwaysNon2xxStatus(expr) {
  if (!expr) return false;
  if (expr.type === 'Literal' && typeof expr.value === 'number') {
    return expr.value >= 300;
  }
  if (expr.type === 'ConditionalExpression') {
    return isAlwaysNon2xxStatus(expr.consequent) && isAlwaysNon2xxStatus(expr.alternate);
  }
  return false;
}

function isNon2xxNextResponseInit(initNode) {
  if (!initNode || initNode.type !== 'ObjectExpression') {
    return false;
  }
  const statusProp = initNode.properties.find(
    (prop) =>
      prop.type === 'Property' &&
      !prop.computed &&
      ((prop.key.type === 'Identifier' && prop.key.name === 'status') ||
        (prop.key.type === 'Literal' && prop.key.value === 'status'))
  );
  if (!statusProp) {
    return false;
  }
  return isAlwaysNon2xxStatus(statusProp.value);
}

const noUntaggedApiJsonRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'disallow untagged 2xx NextResponse.json() calls in wrapped API routes and shared API route helpers',
      category: 'Best Practices',
      recommended: true,
    },
    schema: [],
    messages: {
      untaggedApiJson:
        "Avoid untagged 2xx NextResponse.json() in wrapped API routes and helpers. Use apiJson() (when the payload includes a `success` field) or apiData() (to wrap bare data in `{ success: true, data }`) from '@/utils/apiResponse' so withApiMiddleware skips double-serialization.",
    },
  },
  create(context) {
    const filename = context.filename ?? context.getFilename?.() ?? '';
    if (isTestFilePath(filename)) {
      return {};
    }

    let wrapperCount = 0;
    let nonPreserveWrapperCount = 0;
    const preserveBodyOptionNames = new Set();
    const wrapperCalls = [];
    const candidateCalls = [];

    function isPreserveOptionsNode(optionsNode) {
      if (!optionsNode) return false;
      if (optionsNode.type === 'ObjectExpression') {
        return hasPreserveResponseBodyTrue(optionsNode);
      }
      if (optionsNode.type === 'Identifier') {
        return preserveBodyOptionNames.has(optionsNode.name);
      }
      return false;
    }

    function isInsidePreserveWrapperResolved(node) {
      let current = node.parent;
      while (current) {
        if (
          current.type === 'CallExpression' &&
          current.callee.type === 'Identifier' &&
          current.callee.name === 'withApiMiddleware' &&
          isPreserveOptionsNode(current.arguments[1])
        ) {
          return true;
        }
        current = current.parent;
      }
      return false;
    }

    return {
      VariableDeclarator(node) {
        if (
          node.id.type === 'Identifier' &&
          node.init &&
          hasPreserveResponseBodyTrue(node.init)
        ) {
          preserveBodyOptionNames.add(node.id.name);
        }
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && ROUTE_WRAPPERS.has(node.callee.name)) {
          wrapperCount += 1;
          wrapperCalls.push(node);
          return;
        }

        if (
          node.callee.type === 'MemberExpression' &&
          !node.callee.computed &&
          node.callee.object.type === 'Identifier' &&
          node.callee.object.name === 'NextResponse' &&
          node.callee.property.type === 'Identifier' &&
          node.callee.property.name === 'json'
        ) {
          if (!isNon2xxNextResponseInit(node.arguments[1])) {
            candidateCalls.push(node);
          }
        }
      },
      'Program:exit'() {
        if (candidateCalls.length === 0) {
          return;
        }

        for (const call of wrapperCalls) {
          const isPreserve =
            call.callee.name === 'withApiMiddleware' &&
            isPreserveOptionsNode(call.arguments[1]);
          if (!isPreserve) {
            nonPreserveWrapperCount += 1;
          }
        }

        const isWrappedFile = nonPreserveWrapperCount > 0;
        const isPreserveOnlyWrappedFile = wrapperCount > 0 && nonPreserveWrapperCount === 0;
        const isSharedHelper = !isPreserveOnlyWrappedFile && isSharedApiHelperPath(filename);

        if (!isWrappedFile && !isSharedHelper) {
          return;
        }

        for (const callNode of candidateCalls) {
          if (isInsidePreserveWrapperResolved(callNode)) {
            continue;
          }
          context.report({
            node: callNode,
            messageId: 'untaggedApiJson',
          });
        }
      },
    };
  },
};

export default noUntaggedApiJsonRule;
