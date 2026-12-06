// Darkroom: slow images made on the mesh (github.com/ozykhan/impossible-mesh), a network of
// ordinary computers that pull jobs from a coordinator. An image waits in the mesh's queue until a
// machine takes it, so it takes minutes, not seconds. Shared by the backend (what it asks the mesh
// for) and the page (what it offers and how it names a machine).

import { ASPECTS, type AspectId } from './aspect';

/** The shapes Darkroom offers, each at about one megapixel in multiples of 64 (the sizes the mesh was asked to support). */
export const DARKROOM_SIZES: Array<[number, number]> = [
  [1024, 1024],
  [896, 1152],
  [1152, 896],
  [768, 1344],
  [1344, 768],
];

/** The aspect ratios Darkroom offers: the ones its sizes cover closely. */
export const DARKROOM_ASPECTS: AspectId[] = ['1:1', '3:4', '4:3', '9:16', '16:9'];

export function isDarkroomAspect(a: unknown): a is AspectId {
  return typeof a === 'string' && (DARKROOM_ASPECTS as string[]).includes(a);
}

export const darkroomAspects = () => ASPECTS.filter((a) => isDarkroomAspect(a.id));

/** A node id (a 43-character public key) short enough to read: its first six characters. */
export function shortNode(nodeId: string): string {
  return nodeId.slice(0, 6);
}
