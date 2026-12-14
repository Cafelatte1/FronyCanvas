import React, { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const remarkPlugins = [[remarkGfm, { singleTilde: false }]];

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

const canvasRehypePlugins = [rehypePreserveBlankLines];

const components = {
  img: ({ alt }) => alt ? <span>[{alt}]</span> : null,
  a: ({ href, children }) => (
    <a className="nodrag" href={href} target="_blank" rel="noreferrer">{children}</a>
  ),
};

export const MarkdownText = memo(function MarkdownText({ children, preserveBlankLines }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins}
      rehypePlugins={preserveBlankLines ? canvasRehypePlugins : undefined} components={components}>
      {children}
    </ReactMarkdown>
  );
});
