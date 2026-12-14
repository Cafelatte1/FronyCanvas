import React, { memo } from "react";
import ReactMarkdown from "react-markdown";

const components = {
  img: ({ alt }) => alt ? <span>[{alt}]</span> : null,
  a: ({ href, children }) => (
    <a className="nodrag" href={href} target="_blank" rel="noreferrer">{children}</a>
  ),
};

export const MarkdownText = memo(function MarkdownText({ children }) {
  return <ReactMarkdown components={components}>{children}</ReactMarkdown>;
});
