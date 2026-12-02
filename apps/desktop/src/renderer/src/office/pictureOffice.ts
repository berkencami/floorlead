// The office drawn as one picture (art/floorlead/office-v3.png): the entrance on the left, an open
// office with six desks and room around them, the manager's office top right, the kitchen, a
// lounge and the meeting room along the bottom.
// This file says where people can walk and sit in that picture; the picture itself is the art.
//
// All numbers are pixels of the picture (360 × 234). People walk on a grid of 8 px cells, fine
// enough for the narrow walkways between the desks.
import type { Desk, OfficeLayout, Rect, Tile } from './layout.ts';

export const PICTURE = { width: 360, height: 234 };
const CELL = 8;

/** [x0, y0, x1, y1): pixel rectangles. */
type Box = readonly [number, number, number, number];

/** Floor people can stand on: the rooms and the doorways in the inner walls. */
const FLOOR: Box[] = [
  [8, 38, 248, 143], // the open office (the entrance is on its left wall)
  [248, 113, 352, 143], // the corridor to the meeting room
  [254, 38, 352, 107], // the manager's office
  [284, 104, 305, 116], // its door
  [118, 143, 232, 224], // the lounge
  [237, 149, 352, 224], // the meeting room
  [263, 140, 278, 152], // its door
  [8, 150, 113, 224], // the kitchen
  [72, 140, 87, 152], // its door
];

/** Furniture in the way (chairs at the desks are left free: people sit there). */
const BLOCKED: Box[] = [
  // the open office: six desks in two rows of three
  [43, 42, 84, 74],
  [113, 42, 154, 74],
  [182, 42, 223, 74],
  [43, 80, 84, 112],
  [113, 80, 154, 112],
  [182, 80, 223, 112],
  [10, 15, 28, 40], // plants
  [21, 87, 37, 110],
  [229, 88, 244, 110],
  [148, 15, 167, 40], // printer, against the wall
  [173, 5, 186, 40], // water cooler
  // the manager's office
  [256, 20, 270, 43], // plant
  [326, 18, 350, 67], // bookshelf
  [265, 40, 322, 74], // desk
  [334, 83, 350, 106], // plant
  // the kitchen
  [13, 154, 111, 192], // counter, fridge, vending machine
  [37, 196, 81, 217], // table and chairs
  [10, 200, 26, 222], // plant
  // the lounge (the gap left of the sofa leads to the rug)
  [131, 146, 144, 182], // planters
  [205, 146, 218, 182],
  [150, 165, 198, 188], // sofa
  [158, 194, 190, 211], // table
  [126, 192, 148, 213], // bean bags
  [201, 192, 224, 213],
  // the meeting room
  [276, 151, 321, 167], // whiteboard
  [253, 172, 339, 217], // table and chairs
  [240, 201, 254, 222], // plants
  [336, 201, 350, 222],
];

const inBox = (b: Box, x: number, y: number) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3];

/** The cell that holds a pixel. */
const cellAt = (x: number, y: number): Tile => ({ x: Math.floor(x / CELL), y: Math.floor(y / CELL) });

/**
 * A desk chair seen from behind: people walk to `chair`, then sit with their feet at `feetY`,
 * hidden below `clipY` by the chair's back, so their head and shoulders show over it.
 */
function seat(x: number, chairY: number, feetY: number, clipY: number): Desk {
  return { seat: cellAt(x, chairY), sit: { x, y: feetY, clip: clipY } };
}

/** Places to stand for people beyond the six desks. */
const STANDING: Array<[number, number]> = [
  [100, 128],
  [170, 128],
  [236, 128],
  [164, 218],
];

export function buildPictureLayout(): OfficeLayout {
  const width = Math.ceil(PICTURE.width / CELL);
  const height = Math.ceil(PICTURE.height / CELL);
  const desks: Desk[] = [];
  // The left desks last: they sit under the project card.
  const rows = { front: [76, 74, 63], back: [116, 113, 102] } as const;
  const order: Array<[number, keyof typeof rows]> = [
    [132, 'front'],
    [202, 'front'],
    [132, 'back'],
    [202, 'back'],
    [63, 'back'],
    [63, 'front'],
  ];
  for (const [x, row] of order) {
    const [chairY, feetY, clipY] = rows[row];
    desks.push(seat(x, chairY, feetY, clipY));
  }
  for (const [x, y] of STANDING) desks.push({ seat: cellAt(x, y), stand: true });

  const door = cellAt(12, 124);
  const lounge: Rect = { x0: 15, y0: 18, x1: 28, y1: 27 };
  return {
    width,
    height,
    tile: CELL,
    lounge,
    manager: seat(294, 96, 84, 73),
    desks,
    door,
    isWalkable(x, y) {
      const cx = x * CELL + CELL / 2;
      const cy = y * CELL + CELL / 2;
      return FLOOR.some((b) => inBox(b, cx, cy)) && !BLOCKED.some((b) => inBox(b, cx, cy));
    },
  };
}
