import React from "react";

const paths = {
  image: "M3.5 4.5h17v15h-17zM4 16l5-5 4 4 3-3 4.5 4.5M15 8a1 1 0 1 0 0-.01",
  check: "m5 12 4 4L19 6",
};

export function BoardIcon({ icon, size = 19 }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[icon]} />
    </svg>
  );
}
