const ATTRIBUTE = /[^\s=/>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?/g;
const INDENT_STEP = "  ";

function withoutSpacesAroundEquals(attribute) {
  const equals = attribute.indexOf("=");
  if (equals === -1) return attribute;
  return `${attribute.slice(0, equals).trimEnd()}=${attribute.slice(equals + 1).trimStart()}`;
}

function splitStartTag(text) {
  const selfClosing = text.endsWith("/>");
  const body = text.slice(1, selfClosing ? -2 : -1);
  const [tagName] = body.match(/^\S+/);
  const attributes = body.slice(tagName.length).match(ATTRIBUTE) ?? [];
  return { attributes: attributes.map(withoutSpacesAroundEquals), selfClosing, tagName };
}

function lineIndent(source, offset) {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  return source.slice(lineStart, offset).match(/^\s*/)[0];
}

export default {
  meta: {
    type: "layout",
    fixable: "whitespace",
    docs: { description: "Puts each attribute of a custom element (a tag with a hyphen) on its own line" },
    schema: [{ type: "object", properties: { minAttributes: { type: "integer", minimum: 1 } }, additionalProperties: false }],
    messages: { split: "Put each attribute of <{{ tagName }}> on its own line." },
  },
  create(context) {
    const minAttributes = context.options[0]?.minAttributes ?? 2;
    const source = context.sourceCode.getText();

    return {
      Element(node) {
        if (!node.name.includes("-")) return;
        const start = node.startSourceSpan.start.offset;
        const end = node.startSourceSpan.end.offset;
        const text = source.slice(start, end);
        const { attributes, selfClosing, tagName } = splitStartTag(text);
        if (attributes.length < minAttributes) return;

        const indent = lineIndent(source, start);
        const lines = attributes.map((attribute) => `\n${indent}${INDENT_STEP}${attribute}`).join("");
        const expected = `<${tagName}${lines}\n${indent}${selfClosing ? "/>" : ">"}`;
        if (text === expected) return;

        context.report({
          loc: { start: context.sourceCode.getLocFromIndex(start), end: context.sourceCode.getLocFromIndex(end) },
          messageId: "split",
          data: { tagName },
          fix: (fixer) => fixer.replaceTextRange([start, end], expected),
        });
      },
    };
  },
};
