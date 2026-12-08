// The block roots the light client starts from, and the beacon nodes it asks. Written by tools/checkpoint.py,
// which takes a finalized root only when two independent beacon nodes report the same one and the light client
// can start from it. A root is trusted for 14 days (site/light.js); a build older than that stops claiming proof.
export const CHECKPOINTS = {
  1: { root: '0xbf0a920f26794bd03e677ea001a5adefb000e052ef83710cd7e262b39cb1ec04', slot: 15821600, date: '2026-12-07' },
  11155111: { root: '0x294995febe3a0a148ec4e82fe5daed7f32150062181359eab986435ead3cfd55', slot: 11745792, date: '2026-12-07' },
};
// Beacon API servers with CORS that serve the light-client routes. None is trusted: a wrong reply fails its
// signature or its Merkle branch. More than one is listed so that one being down does not end proving.
export const BEACONS = {
  1: ['https://lodestar-mainnet.chainsafe.io', 'https://ethereum-beacon-api.publicnode.com'],
  11155111: ['https://lodestar-sepolia.chainsafe.io'],
};
