import React from "react";

const paths = {
  select: "M5 3l14 10-6.5 1.1-3.1 5.9L5 3z",
  pan: "M8 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v6a6 6 0 0 1-6 6h-2c-2 0-3.5-1-4.5-2.5l-3.4-5.3a1.5 1.5 0 0 1 2.4-1.8L8 13z",
  scene: "M3.5 5.5h17v13h-17zM3.5 9.5h17M8 13h8M8 16h5",
  text: "M5 7V4h14v3M12 4v16M8 20h8",
  rect: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
  ellipse: "M21 12a9 7 0 1 0-18 0a9 7 0 1 0 18 0z",
  link: "M4 18 19 5m-6 0h6v6",
  stroke: "m14.5 5.5 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20z",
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
