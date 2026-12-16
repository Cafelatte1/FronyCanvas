import React, { memo } from "react";
import { BaseEdge, getBezierPath } from "@xyflow/react";

// A connection drawn along the route the editor worked out for it (FCV-064, `shared/edge-route.js`): the sides
// that face each other, or round a card in the way. Without a route (an end not placed yet) it falls back to
// the flow's own curve between the connect handles.
export const StoryEdge = memo(function StoryEdge({
  id, data, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style, label,
  labelStyle, labelShowBg, labelBgStyle, labelBgPadding, labelBgBorderRadius, interactionWidth,
}) {
  const route = data?.route;
  const [fallback, fallbackX, fallbackY] = route ? [] : getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <BaseEdge id={id} path={route?.path ?? fallback} labelX={route?.label.x ?? fallbackX} labelY={route?.label.y ?? fallbackY}
      label={label} labelStyle={labelStyle} labelShowBg={labelShowBg} labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding} labelBgBorderRadius={labelBgBorderRadius}
      markerEnd={markerEnd} style={style} interactionWidth={interactionWidth} />
  );
});
