import React from "react";

const paths = {
  image: "M3.5 4.5h17v15h-17zM4 16l5-5 4 4 3-3 4.5 4.5M15 8a1 1 0 1 0 0-.01",
  fitHeight: "M5 3.5h14M5 20.5h14M12 7v10M9 9.5l3-3 3 3M9 14.5l3 3 3-3",
  images: "M7.5 7.5h13v12h-13zM3.5 16.5v-12h13M8 16.5l3.5-3.5 3 3 2-2 3.5 3.5",
  release: "M13 4.5H3.5v15H13M9 12h11.5M17.5 9l3 3-3 3",
  memo: "M4.5 3.5h15v11l-5 5h-10zM14.5 19.5v-5h5M8 8h8M8 11.5h5",
  focusEdit: "M3.5 8.5v-5h5M15.5 3.5h5v5M20.5 15.5v5h-5M8.5 20.5h-5v-5M8 10h8M8 14h5",
};

export function BoardIcon({ icon, size = 19 }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[icon]} />
    </svg>
  );
}
