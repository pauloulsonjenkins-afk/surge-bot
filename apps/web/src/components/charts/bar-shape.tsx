import { Rectangle, type BarShapeProps, type RectangleProps } from "recharts";

/** What a row may set on its bar: colour and opacity, never its size or position. */
type BarStyle = Pick<RectangleProps, "fill" | "fillOpacity" | "opacity" | "stroke">;

/**
 * A Bar `shape` that styles each bar from its own data row: Recharts 3's replacement for one <Cell> per row (Cell is
 * deprecated and goes in Recharts 4). The bar keeps everything Recharts gives it (size, position, the Bar's radius); only
 * what `style` returns (a fill, an opacity) is laid over it. Made once per chart at module level, not on each render.
 */
export function barShape<Row>(style: (row: Row) => BarStyle) {
  return function StyledBar(props: BarShapeProps) {
    return <Rectangle {...props} {...style(props.payload as Row)} />;
  };
}
