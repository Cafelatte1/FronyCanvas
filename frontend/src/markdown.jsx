import React, { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { RefMention, rehypeMentions } from "./node-refs.jsx";

const remarkPlugins = [[remarkGfm, { singleTilde: false }]];

// A table cell can break its line only with <br>. Some AI chats copy such a cell as `<br>`, a blank line
// and `<br>`, which ends the table in the middle of a row: join those rows back up before parsing (FCV-036).
const splitRow = /^([ \t]*\|.*?)<br\s*\/?>[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*<br\s*\/?>(?=[^\n]*\|)/gm;
export function joinSplitTableRows(markdown) {
  let text = String(markdown ?? "");
  for (let previous; previous !== text;) {
    previous = text;
    text = text.replace(splitRow, "$1<br>");
  }
  return text;
}

// Raw HTML shows as text, except <br>: it is how Markdown tables write a line break inside a cell.
const breakTags = /^\s*(?:<br\s*\/?>\s*)+$/i;
function rehypeLineBreaks() {
  function visit(node) {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type === "raw" && breakTags.test(child.value)) {
        return child.value.match(/<br/gi).map(() => ({ type: "element", tagName: "br", properties: {}, children: [] }));
      }
      visit(child);
      return [child];
    });
  }
  return visit;
}

function rehypePreserveBlankLines() {
  return (tree, file) => {
    const lines = String(file.value).split(/\r\n?|\n/);
    if (lines.at(-1) === "") lines.pop();
    const children = [];
    let nextLine = 0;

    function appendBlankLines(end) {
      const count = lines.slice(nextLine, end).filter((line) => !line.trim()).length;
      if (count) children.push({
        type: "element",
        tagName: "div",
        properties: { className: ["markdown-blank-lines"], ariaHidden: "true", style: `block-size: ${count}lh` },
        children: [],
      });
    }

    for (const block of tree.children) {
      if (block.position) {
        appendBlankLines(block.position.start.line - 1);
        nextLine = block.position.end.line;
      }
      children.push(block);
    }
    if (nextLine) appendBlankLines(lines.length);
    tree.children = children;
  };
}

const blockTags = new Set([
  "blockquote", "div", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre",
  "table", "tbody", "td", "th", "thead", "tr", "ul",
]);
const isBlock = (node) => node?.type === "element" && blockTags.has(node.tagName);

// Canvas paragraphs and list items use `white-space: pre-line` to show soft line breaks.
// Drop the newline-only text Markdown leaves beside blocks, which would show as empty
// lines, and give ordered lists room for their widest number inside the scroll box.
function rehypeCanvasLists() {
  function visit(node) {
    if (!node.children) return;
    node.children = node.children.filter((child, index, siblings) => child.type !== "text" ||
      child.value.trim() || !(isBlock(siblings[index - 1]) || isBlock(siblings[index + 1])));
    if (node.tagName === "ol") {
      const count = node.children.filter((child) => child.tagName === "li").length;
      const digits = String((node.properties.start ?? 1) + count - 1).length;
      node.properties.style = `padding-inline-start: ${digits + 2.3}ch`;
    }
    node.children.forEach(visit);
  }
  return visit;
}

// Each rendered element keeps where its Markdown starts and ends in the source, so a double-click can start
// editing at the same place (FCV-051).
function rehypeSourceOffsets() {
  function visit(node) {
    if (node.type === "element" && node.position?.start.offset !== undefined) {
      node.properties.dataOffset = node.position.start.offset;
      node.properties.dataOffsetEnd = node.position.end.offset;
    }
    node.children?.forEach(visit);
  }
  return visit;
}

const rehypePlugins = [rehypeLineBreaks];
const canvasRehypePlugins = [rehypeSourceOffsets, rehypeLineBreaks, rehypePreserveBlankLines, rehypeCanvasLists];

// The text node and offset under a point on screen, in every browser.
export function textAt(x, y) {
  const caret = document.caretPositionFromPoint?.(x, y) ?? document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? caret?.startContainer;
  return node ? { node, offset: caret.offset ?? caret.startOffset ?? 0 } : null;
}

// Where in `markdown` a point on its rendering in `root` falls (FCV-051): the clicked text found in the source
// of the innermost element under the point, else that element's start; between blocks, the end of the one
// above. Text the renderer changed (an entity, a joined table row) lands at its element's start.
export function sourceOffsetAt(root, x, y, markdown) {
  const source = joinSplitTableRows(markdown);
  const clamp = (offset) => Math.max(0, Math.min(String(markdown ?? "").length, offset));
  const hit = textAt(x, y);
  const element = hit && root.contains(hit.node) && (hit.node.nodeType === Node.TEXT_NODE ? hit.node.parentElement : hit.node).closest("[data-offset]");
  if (element && root.contains(element)) {
    const start = Number(element.dataset.offset);
    if (hit.node.nodeType === Node.TEXT_NODE) {
      const found = source.indexOf(hit.node.data, start);
      if (found !== -1 && found < Number(element.dataset.offsetEnd)) return clamp(found + hit.offset);
    }
    return clamp(start);
  }
  const above = [...root.querySelectorAll("[data-offset]")].filter((item) => item.getBoundingClientRect().top <= y).at(-1);
  return clamp(above ? Number(above.dataset.offsetEnd) : 0);
}

const components = {
  img: ({ alt }) => alt ? <span>[{alt}]</span> : null,
  a: ({ href, children }) => (
    <a className="nodrag" href={href} target="_blank" rel="noreferrer">{children}</a>
  ),
};

// A node card's body also shows its @ref mentions (FCV-085); memos, descriptions and previews keep them as text.
const mentionRehypePlugins = [rehypeMentions, ...canvasRehypePlugins];
const mentionComponents = { ...components, "node-ref": RefMention };

export const MarkdownText = memo(function MarkdownText({ children, preserveBlankLines, mentions }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins}
      rehypePlugins={mentions ? mentionRehypePlugins : preserveBlankLines ? canvasRehypePlugins : rehypePlugins}
      components={mentions ? mentionComponents : components}>
      {joinSplitTableRows(children)}
    </ReactMarkdown>
  );
});
