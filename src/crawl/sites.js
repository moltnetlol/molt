// Every site the crawlers may read. Add a line to give them more to read.
// A second value limits the crawlers to those parts of the site, for sites that are not only about crypto.
export const SITE_LIST = [
  // Solana core and tooling
  ['https://solana.com/docs', ['/docs', '/developers', '/learn', '/news']], ['https://docs.anza.xyz/'], ['https://www.anchor-lang.com/docs', ['/docs']],
  ['https://www.solana-program.com/docs', ['/docs']],
  ['https://www.helius.dev/docs', ['/docs', '/blog']], ['https://www.helius.dev/blog', ['/blog']], ['https://docs.triton.one/'], ['https://www.quicknode.com/guides/tags/solana', ['/guides']],
  ['https://docs.shyft.to/'], ['https://www.zkcompression.com/'], ['https://docs.squads.so/main'], ['https://docs.solflare.com/solflare'],
  ['https://docs.phantom.com/introduction'], ['https://docs.backpack.exchange/'],
  ['https://www.metaplex.com/docs', ['/docs']], ['https://docs.tensor.trade/'],
  ['https://docs.jito.wtf/'], ['https://www.jito.network/docs/jitosol/introduction-to-jito/', ['/docs', '/blog']], ['https://docs.marinade.finance/'],
  // Solana DeFi
  ['https://developers.jup.ag/docs/get-started', ['/docs']], ['https://docs.raydium.io/'], ['https://docs.orca.so/'], ['https://docs.meteora.ag/get-started'],
  ['https://docs.kamino.com/'], ['https://docs.marginfi.com/'], ['https://docs.velocity.exchange/protocol'], ['https://docs.zeta.markets/'], ['https://docs.phoenix.trade/'],
  ['https://docs.save.finance/'], ['https://docs.parcl.co/'], ['https://docs.pyth.network/pro'], ['https://docs.flash.trade/flash-trade'],
  ['https://docs.solayer.org/documentation/solayer-chain'], ['https://wormhole.com/docs/', ['/docs']], ['https://docs.debridge.com/'],
  // Ethereum and its tooling
  ['https://ethereum.org/developers/docs/', ['/developers', '/whitepaper', '/roadmap', '/staking', '/defi', '/smart-contracts', '/wallets', '/nft', '/dao', '/layer-2', '/bridges', '/governance', '/security', '/gas', '/what-is-ethereum', '/eth', '/web3', '/decentralized-identity', '/zero-knowledge-proofs']], ['https://eips.ethereum.org/'], ['https://ethresear.ch/'], ['https://ethereum-magicians.org/'], ['https://blog.ethereum.org/'],
  ['https://docs.soliditylang.org/en/latest/'], ['https://docs.openzeppelin.com/contracts'], ['https://docs.ethers.org/v6/'], ['https://viem.sh/docs/getting-started', ['/docs']],
  ['https://geth.ethereum.org/docs', ['/docs']], ['https://reth.rs/'], ['https://lighthouse-book.sigmaprime.io/'], ['https://docs.flashbots.net/'], ['https://docs.ens.domains/'],
  ['https://docs.metamask.com/'], ['https://docs.erc4337.io/'], ['https://www.getfoundry.sh/'],
  // Other chains and layer 2s
  ['https://docs.optimism.io/'], ['https://docs.arbitrum.io/'], ['https://docs.base.org/'], ['https://docs.polygon.technology/'], ['https://docs.zksync.io/'], ['https://docs.starknet.io/'],
  ['https://docs.celestia.org/'], ['https://docs.sui.io/'], ['https://aptos.dev/'], ['https://docs.near.org/'], ['https://docs.ton.org/'], ['https://docs.cosmos.network/'],
  ['https://developers.polkadot.com/'], ['https://docs.monad.xyz/'], ['https://docs.berachain.com/'], ['https://docs.sei.io/'], ['https://docs.eclipse.xyz/'], ['https://docs.sonicsvm.org/'],
  ['https://hyperliquid.gitbook.io/hyperliquid-docs', ['/hyperliquid-docs']], ['https://docs.bnbchain.org/'],
  // Bitcoin
  ['https://developer.bitcoin.org/devguide/'], ['https://bitcoinops.org/en/topics/'], ['https://docs.lightning.engineering/'],
  ['https://bitcoin.org/en/how-it-works'], ['https://docs.stacks.co/'],
  // DeFi elsewhere
  ['https://developers.uniswap.org/docs', ['/docs']], ['https://blog.uniswap.org/'], ['https://aave.com/docs', ['/docs']], ['https://governance.aave.com/'], ['https://gov.uniswap.org/'],
  ['https://docs.lido.fi/'], ['https://docs.curve.finance/'], ['https://docs.compound.xyz/'], ['https://docs.balancer.fi/'], ['https://docs.morpho.org/get-started/'], ['https://docs.ethena.fi/'],
  ['https://developers.skyeco.com/'], ['https://docs.sky.money/'], ['https://docs.yearn.fi/'], ['https://docs.rocketpool.net/'], ['https://docs.synthetix.io/'], ['https://docs.dydx.xyz/'],
  ['https://docs.cow.fi/'], ['https://business.1inch.com/portal/documentation/overview/welcome', ['/portal/documentation']], ['https://docs.gmx.io/'], ['https://docs.pendle.finance/'],
  // Bridges, oracles and data
  ['https://docs.chain.link/'], ['https://docs.layerzero.network/'], ['https://docs.axelar.dev/infrastructure'], ['https://docs.across.to/'], ['https://thegraph.com/docs/en/', ['/docs']],
  ['https://docs.dune.com/'], ['https://docs.llama.fi/'], ['https://docs.ipfs.tech/'], ['https://docs.filecoin.io/'], ['https://docs.arweave.org/developers'], ['https://docs.irys.xyz/'],
  // AI and compute networks
  ['https://www.bittensor.com/docs', ['/docs']], ['https://akash.network/docs/', ['/docs']], ['https://docs.oceanprotocol.com/'], ['https://whitepaper.virtuals.io/'], ['https://learn.nosana.com/'],
  ['https://io.net/docs/guides/getting-started', ['/docs']], ['https://docs.gensyn.ai/'],
  // Research and learning
  ['https://www.paradigm.xyz/writing', ['/writing', '/20']], ['https://a16zfrontier.com/posts/', ['/posts']], ['https://vitalik.eth.limo/', ['/general', '/']], ['https://rekt.news/'],
  ['https://www.kraken.com/learn', ['/learn']], ['https://www.ledger.com/academy', ['/academy']],
  ['https://en.wikipedia.org/wiki/Solana_(blockchain_platform)', ['/wiki/Solana', '/wiki/Bitcoin', '/wiki/Ethereum', '/wiki/Blockchain', '/wiki/Cryptocurrency', '/wiki/Smart_contract', '/wiki/Proof_of_', '/wiki/Decentralized_finance', '/wiki/Stablecoin', '/wiki/Non-fungible_token', '/wiki/Merkle_tree', '/wiki/Public-key_cryptography', '/wiki/Elliptic-curve', '/wiki/Byzantine_fault', '/wiki/Consensus_(computer_science)', '/wiki/Cryptographic_hash_function', '/wiki/Digital_signature', '/wiki/EdDSA', '/wiki/Zero-knowledge_proof', '/wiki/Tether_', '/wiki/USDC', '/wiki/Uniswap', '/wiki/Satoshi_Nakamoto', '/wiki/Vitalik_Buterin', '/wiki/Anatoly_Yakovenko', '/wiki/Cryptocurrency_wallet', '/wiki/Decentralized_autonomous_organization', '/wiki/Initial_coin_offering', '/wiki/Lightning_Network', '/wiki/Double-spending']],
];
