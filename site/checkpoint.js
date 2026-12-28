// The block roots the light client starts from, and the beacon nodes it asks. Written by tools/checkpoint.py,
// which takes a finalized root only when two independent beacon nodes report the same one and the light client
// can start from it. A root is trusted for 14 days (site/light.js); a build older than that stops claiming proof.
export const CHECKPOINTS = {
  1: { root: '0x93881dfa01bcfe142767ef43f6a52502827db43764ae5b093ce34a1fa32c2f75', slot: 15971936, date: '2026-12-28' },
  11155111: { root: '0x3d0a9ba5b1e61a8b4c1b5f6a3992c5287e0e5a521b747163d08db450539594ae', slot: 11896128, date: '2026-12-28' },
};
// Beacon API servers with CORS that serve the light-client routes. None is trusted: a wrong reply fails its
// signature or its Merkle branch. More than one is listed so that one being down does not end proving.
export const BEACONS = {
  1: ['https://lodestar-mainnet.chainsafe.io', 'https://ethereum-beacon-api.publicnode.com'],
  11155111: ['https://lodestar-sepolia.chainsafe.io'],
};
