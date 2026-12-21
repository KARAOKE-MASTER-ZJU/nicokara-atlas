// 分类触屏长按拖动的纯逻辑行为检查：落点分区、容器边界、滚动取消阈值与边缘自动滚动。
import assert from "node:assert/strict";
import test from "node:test";
import {
  DROP_ZONE_MARGIN,
  TOUCH_CANCEL_DISTANCE,
  computeAutoScrollDelta,
  computeDropPlace,
  exceededTouchCancelDistance,
  resolveTouchDropTarget,
} from "../src/components/ui/category-touch-drag.ts";

const container = { top: 100, bottom: 420, left: 16, right: 374, height: 320 };
const rows = [
  {
    id: "category:ll",
    top: 108,
    bottom: 142,
    height: 34,
    hasExpandedChildren: true,
  },
  {
    id: "category:muse",
    top: 143,
    bottom: 177,
    height: 34,
    hasExpandedChildren: false,
  },
  {
    id: "category:bgd",
    top: 178,
    bottom: 212,
    height: 34,
    hasExpandedChildren: false,
  },
];

test("行内落点按上下 1/4 分区，展开着的上级下沿仍算放进去", () => {
  assert.equal(computeDropPlace(108, 108, 34, false), "before");
  assert.equal(computeDropPlace(116, 108, 34, false), "before");
  assert.equal(computeDropPlace(125, 108, 34, false), "inside");
  assert.equal(computeDropPlace(138, 108, 34, false), "after");
  // 展开着的上级下沿紧挨它的第一个下级，算放进该上级
  assert.equal(computeDropPlace(138, 108, 34, true), "inside");
  // 上沿依然可以排在它前面
  assert.equal(computeDropPlace(110, 108, 34, true), "before");
});

test("长按等待期间小幅抖动不取消，滑动超过阈值交给原生滚动", () => {
  assert.equal(exceededTouchCancelDistance(100, 200, 104, 206), false);
  assert.equal(
    exceededTouchCancelDistance(100, 200, 100, 200 + TOUCH_CANCEL_DISTANCE),
    false,
  );
  assert.equal(
    exceededTouchCancelDistance(100, 200, 100, 200 + TOUCH_CANCEL_DISTANCE + 1),
    true,
  );
});

test("触点落点解析覆盖行前、行中、行后、行间缝隙、顶层最后与拖出容器取消", () => {
  // 行内上/中/下
  assert.deepEqual(resolveTouchDropTarget(180, 145, container, rows), {
    key: "category:muse",
    place: "before",
  });
  assert.deepEqual(resolveTouchDropTarget(180, 160, container, rows), {
    key: "category:muse",
    place: "inside",
  });
  assert.deepEqual(resolveTouchDropTarget(180, 175, container, rows), {
    key: "category:muse",
    place: "after",
  });
  // 展开着的上级下沿仍算放进去
  assert.deepEqual(resolveTouchDropTarget(180, 140, container, rows), {
    key: "category:ll",
    place: "inside",
  });
  // 落在相邻两行的 1px 缝隙里也能稳定归属
  assert.deepEqual(resolveTouchDropTarget(180, 177.2, container, rows), {
    key: "category:muse",
    place: "after",
  });
  assert.deepEqual(resolveTouchDropTarget(180, 177.8, container, rows), {
    key: "category:bgd",
    place: "before",
  });
  // 拖到第一行上方（仍在缓冲区内）：排到第一行前面
  assert.deepEqual(resolveTouchDropTarget(180, 102, container, rows), {
    key: "category:ll",
    place: "before",
  });
  // 拖到最后一行下方的尾部空白区：放到顶层最后
  assert.deepEqual(resolveTouchDropTarget(180, 235, container, rows), {
    key: "category",
    place: "inside",
  });
  // 拖离列表容器过远：清空落点，松手不改顺序
  assert.equal(
    resolveTouchDropTarget(
      container.left - DROP_ZONE_MARGIN - 5,
      160,
      container,
      rows,
    ),
    null,
  );
  assert.equal(
    resolveTouchDropTarget(
      180,
      container.bottom + DROP_ZONE_MARGIN + 5,
      container,
      rows,
    ),
    null,
  );
  assert.equal(resolveTouchDropTarget(180, 160, container, []), null);
});

test("手指移到列表上下边缘外缓冲区时，只落到可见行，不落到被 overflow 裁掉的不可见行", () => {
  // 模拟一个滚动到中段的列表：上方 c_above 被裁掉，下方 c_peek 只露出 6px，c_below 完全不可见
  const midContainer = {
    top: 100,
    bottom: 210,
    left: 16,
    right: 374,
    height: 110,
  };
  const scrolledRows = [
    {
      id: "category:above",
      top: 60,
      bottom: 94,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:top_peek",
      top: 95,
      bottom: 105,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:vis1",
      top: 106,
      bottom: 140,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:vis2",
      top: 141,
      bottom: 175,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:vis3",
      top: 176,
      bottom: 204,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:bottom_peek",
      top: 205,
      bottom: 239,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:below",
      top: 240,
      bottom: 274,
      height: 34,
      hasExpandedChildren: false,
    },
  ];

  // 手指移到列表上方 20px（正好落在不可见的 category:above 坐标上）：应落到最顶可见行 vis1 前面
  assert.deepEqual(
    resolveTouchDropTarget(180, 80, midContainer, scrolledRows),
    {
      key: "category:vis1",
      place: "before",
    },
  );
  // 手指移到列表下方 25px（正好落在被裁掉的 bottom_peek / below 坐标上）：应落到最底可见行 vis3 后面，且不误判为顶层最后
  assert.deepEqual(
    resolveTouchDropTarget(180, 235, midContainer, scrolledRows),
    {
      key: "category:vis3",
      place: "after",
    },
  );
  // 即使手指压在底部只露 5px 的 bottom_peek 上沿，也归到可见行 vis3 后面
  assert.deepEqual(
    resolveTouchDropTarget(180, 208, midContainer, scrolledRows),
    {
      key: "category:vis3",
      place: "after",
    },
  );

  // 当列表滚到真正底部（最后一行在容器内完整可见）时，拖到最后一行下方才归为顶层最后
  const bottomRows = [
    {
      id: "category:above",
      top: 60,
      bottom: 94,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:vis1",
      top: 106,
      bottom: 140,
      height: 34,
      hasExpandedChildren: false,
    },
    {
      id: "category:last",
      top: 141,
      bottom: 175,
      height: 34,
      hasExpandedChildren: false,
    },
  ];
  assert.deepEqual(resolveTouchDropTarget(180, 225, midContainer, bottomRows), {
    key: "category",
    place: "inside",
  });
});

test("靠近列表上下边缘时自动滚动并加速，中间安全区不滚动，单帧步长有上限", () => {
  // 中间区域不滚
  assert.equal(computeAutoScrollDelta(260, 100, 420, 16), 0);
  // 上边缘向上滚，越靠近顶部越快
  const upGentle = computeAutoScrollDelta(135, 100, 420, 16);
  const upFast = computeAutoScrollDelta(104, 100, 420, 16);
  assert.ok(upGentle < 0);
  assert.ok(upFast < upGentle);
  // 下边缘向下滚，越靠近底部越快
  const downGentle = computeAutoScrollDelta(385, 100, 420, 16);
  const downFast = computeAutoScrollDelta(416, 100, 420, 16);
  assert.ok(downGentle > 0);
  assert.ok(downFast > downGentle);
  // 掉帧或切后台返回后单帧滚动步长受限，不会瞬移
  const hugeDt = computeAutoScrollDelta(450, 100, 420, 5000);
  assert.ok(hugeDt > 0 && hugeDt <= 20);
  assert.equal(computeAutoScrollDelta(120, 100, 100, 16), 0);
  assert.equal(computeAutoScrollDelta(120, 100, 420, 0), 0);
});
