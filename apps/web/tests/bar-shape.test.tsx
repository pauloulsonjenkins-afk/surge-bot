/**
 * The shared bar shape (src/components/charts/bar-shape.tsx), which replaced Recharts' deprecated <Cell>: each bar is drawn
 * with its own row's colour, and keeps the size, position and rounded corners Recharts hands it. (Recharts lays a chart
 * out only in the browser, so the shape is rendered here with the props a Bar gives it.)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import type { BarShapeProps } from "recharts";
import { barShape } from "../src/components/charts/bar-shape";

const props = (pnl: number) => ({ x: 10, y: 20, width: 30, height: 40, radius: [4, 4, 4, 4], payload: { pnl }, index: 0, isActive: false }) as unknown as BarShapeProps;

test("each bar takes its own row's colour, keeping its size and rounded corners", () => {
  const Shape = barShape<{ pnl: number }>((d) => ({ fill: d.pnl >= 0 ? "green" : "red", fillOpacity: 0.4 }));
  const up = renderToStaticMarkup(<Shape {...props(5)} />);
  const down = renderToStaticMarkup(<Shape {...props(-3)} />);
  assert.match(up, /fill="green"/);
  assert.match(down, /fill="red"/);
  assert.match(up, /fill-opacity="0.4"/);
  // Drawn where Recharts put it (starts at x 10, y 20 + the corner), with arcs for the rounded corners.
  assert.match(up, /d="M\s?10,\s?24/);
  assert.match(up, /A\s?4,\s?4/);
});
