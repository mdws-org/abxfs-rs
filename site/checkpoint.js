// The block roots the light client starts from, and the beacon nodes it asks. Written by tools/checkpoint.py,
// which takes a finalized root only when two independent beacon nodes report the same one and the light client
// can start from it. A root is trusted for 14 days (site/light.js); a build older than that stops claiming proof.
export const CHECKPOINTS = {
  1: { root: '0x670e5bf55cb1cbff9488d158fa93365f39093f81563042950805971a323f6a99', slot: 15771104, date: '2026-11-30' },
  11155111: { root: '0x4f5287da5ebcfc0cba66c2dddbed5e9395ebc8a3c12dba7ffa6a2cb0af4c00d3', slot: 11695328, date: '2026-11-30' },
};
// Beacon API servers with CORS that serve the light-client routes. None is trusted: a wrong reply fails its
// signature or its Merkle branch. More than one is listed so that one being down does not end proving.
export const BEACONS = {
  1: ['https://lodestar-mainnet.chainsafe.io', 'https://ethereum-beacon-api.publicnode.com'],
  11155111: ['https://lodestar-sepolia.chainsafe.io'],
};
