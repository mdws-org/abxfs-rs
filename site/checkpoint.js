// The block roots the light client starts from, and the beacon nodes it asks. Written by tools/checkpoint.py,
// which takes a finalized root only when two independent beacon nodes report the same one and the light client
// can start from it. A root is trusted for 14 days (site/light.js); a build older than that stops claiming proof.
export const CHECKPOINTS = {
  1: { root: '0xdb43ea1f9cbc27bab7a6181fa10d9bdde8cd940f0f1fd482c43d68f038a8ba67', slot: 15874335, date: '2026-12-15' },
  11155111: { root: '0xfec66d16bd3e7253465324b22d6b2311738bb1c3c6a29c1c08208e2f7f34fbf1', slot: 11798528, date: '2026-12-15' },
};
// Beacon API servers with CORS that serve the light-client routes. None is trusted: a wrong reply fails its
// signature or its Merkle branch. More than one is listed so that one being down does not end proving.
export const BEACONS = {
  1: ['https://lodestar-mainnet.chainsafe.io', 'https://ethereum-beacon-api.publicnode.com'],
  11155111: ['https://lodestar-sepolia.chainsafe.io'],
};
