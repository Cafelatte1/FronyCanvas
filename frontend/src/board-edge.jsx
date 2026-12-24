import React, { memo, useEffect, useMemo, useState } from "react";
import { BaseEdge, getBezierPath } from "@xyflow/react";
import { textFont } from "./card-fonts.js";

// A connection drawn along the route the editor worked out for it (FCV-064, `shared/edge-route.js`): the sides
// that face each other, or round a card in the way. Without a route (an end not placed yet) it falls back to
// the flow's own curve between the connect handles.
export const StoryEdge = memo(function StoryEdge({
  id, data, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style, label,
  labelStyle, labelShowBg, labelBgStyle, labelBgPadding, labelBgBorderRadius, interactionWidth,
}) {
  const route = data?.route;
  const [fallback, fallbackX, fallbackY] = route ? [] : getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  // The flow measures a label once, for its box; measured before the label's font arrived, the box misses the text.
  // A new label object makes it measure again (FCV-113).
  const [fontFor, setFontFor] = useState(null);
  useEffect(() => {
    let live = true;
    if (label) document.fonts.load(`12px ${textFont}`, label).then(() => { if (live) setFontFor(label); }, () => {});
    return () => { live = false; };
  }, [label]);
  const measured = useMemo(() => label && [label], [label, fontFor]);
  return (
    <BaseEdge id={id} path={route?.path ?? fallback} labelX={route?.label.x ?? fallbackX} labelY={route?.label.y ?? fallbackY}
      label={measured} labelStyle={labelStyle} labelShowBg={labelShowBg} labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding} labelBgBorderRadius={labelBgBorderRadius}
      markerEnd={markerEnd} style={style} interactionWidth={interactionWidth} />
  );
});
