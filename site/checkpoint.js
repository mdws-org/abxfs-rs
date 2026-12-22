// The block roots the light client starts from, and the beacon nodes it asks. Written by tools/checkpoint.py,
// which takes a finalized root only when two independent beacon nodes report the same one and the light client
// can start from it. A root is trusted for 14 days (site/light.js); a build older than that stops claiming proof.
export const CHECKPOINTS = {
  1: { root: '0xe68fb8fa4f133987250476a29b1f53f71295ab68122d1b7c3efa6e71102f2fa5', slot: 15921216, date: '2026-12-21' },
  11155111: { root: '0x99663170c53b95c4359b8a3849d3b1f59a8c7c61a31df97ae1c6e9c4d6300861', slot: 11845440, date: '2026-12-21' },
};
// Beacon API servers with CORS that serve the light-client routes. None is trusted: a wrong reply fails its
// signature or its Merkle branch. More than one is listed so that one being down does not end proving.
export const BEACONS = {
  1: ['https://lodestar-mainnet.chainsafe.io', 'https://ethereum-beacon-api.publicnode.com'],
  11155111: ['https://lodestar-sepolia.chainsafe.io'],
};
