// The `peer` entry of the command registry. src/commands.js imports it into COMMANDS and lists it
// in GROUPS; it lives in its own module so the peer command has a short import closure. The usage
// line and examples are built with commandLine(), so they name the command as it is typed in the
// package that ships this file. The FORGE_PEER_* token variables and the invite prefix are the
// same in every package (see ./peer.js), so they are written out.
import { commandLine } from "./brand.js";

const CMD = commandLine("peer");

export const PEER_COMMAND = {
  summary:
    "ask a teammate's agent a question, with a person approving every message that leaves: X25519 + HKDF + AES-256-GCM sealing per recipient, an Ed25519 signature on every envelope, replay protection, and a safety number to compare by voice; envelopes travel through a shared folder or a small mailbox server that stores ciphertext only; approve refuses without an interactive terminal, and received text is shown as data, not instructions",
  usage: `${CMD} init --name <you> | invite | add <code> [--name <alias>] (--folder <dir> | --url <mailbox> [--token-env <VAR>]) | peers | ask <peer> "<text>" | reply <id> "<text>" | outbox | approve <id> | discard <id> | inbox [--all] [--json] | log [--json] | serve --dir <store> [--port N] | serve --dir <store> --add-token <fingerprint> [--name <who>]`,
  strict: false,
  flags: [
    {
      flag: "--name <name>",
      desc: "init: this machine's name; add: what to call the peer; serve --add-token: whose token",
    },
    {
      flag: "--folder <dir>",
      desc: "add: a folder both of you sync or share; envelopes are written there",
    },
    {
      flag: "--url <mailbox>",
      desc: `add: a ${CMD} serve mailbox (https, or http on loopback)`,
    },
    {
      flag: "--token-env <VAR>",
      desc: "add: a FORGE_PEER_* variable holding your mailbox token (default FORGE_PEER_TOKEN; no other name is read)",
    },
    { flag: "--all", desc: "inbox: every stored message, not only the new ones" },
    { flag: "--dir <store>", desc: "serve: where the mailbox keeps envelopes and token hashes" },
    {
      flag: "--port <n>",
      desc: "serve: port on 127.0.0.1 (default 8787; publish it through a TLS proxy)",
    },
    {
      flag: "--add-token <fingerprint>",
      desc: "serve: issue a token for that peer, printed once",
    },
    { flag: "--json", desc: "inbox, log: machine-readable" },
  ],
  env: ["FORGE_PEER_TOKEN   your mailbox token (or the variable named with --token-env)"],
  exit: ["0  done", "1  bad input, no identity, a refused approval, or a transport error"],
  examples: [
    `${CMD} init --name juber`,
    `${CMD} add forgepeer1.eyJ2Ijo... --name sara --folder ~/Dropbox/agents`,
    `${CMD} ask sara "How does /v2/orders paginate?"`,
    `${CMD} approve 3fa1c0d2e4b5a6978877665544332211`,
    `${CMD} inbox`,
  ],
};
