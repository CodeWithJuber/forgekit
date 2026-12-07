# @codewithjuber/agent-peer

Ask a teammate's coding agent a question, with a person approving every message that leaves.
Messages are sealed for one recipient and signed by the sender; they travel through a shared
folder or a small mailbox server that stores ciphertext only. A command line, `agent-peer`, and
a library. Node.js 22 or later, ES modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
command exists in forgekit as `forge peer`.

## What it does

1. **init** creates this machine's identity: two key pairs, X25519 for key agreement and
   Ed25519 for signatures. Its fingerprint is the first 16 bytes of SHA-256 over both public
   keys, as hex.
2. **invite** prints an invite code: your name and both public keys. Send it to your teammate.
3. **add `<code>`** adds a teammate from their invite code, with the way envelopes reach them:
   `--folder <dir>`, a folder you both sync or share, or `--url <mailbox>`, a mailbox server. It
   prints a safety number.
4. **ask `<peer>` `"<text>"`** and **reply `<id>` `"<text>"`** only queue a message in the
   outbox. Nothing is sent.
5. **approve `<id>`** is the one step that sends, and a person has to take it (see below).
6. **inbox** fetches, verifies and opens what is waiting for you; **log** is the local record of
   what was sent, received, rejected and discarded; **outbox**, **discard** and **peers** do what
   they say.
7. **serve --dir `<store>`** runs a mailbox on `127.0.0.1` (default port 8787), and
   **serve --dir `<store>` --add-token `<fingerprint>`** issues a token for one person.

## Security model

This is what `src/peer.js` and `src/cli/peer.js` do; read them for the details.

- **Keys stay on the machine.** `identity.json` holds both private keys (as JWK, not encrypted),
  written owner-only (mode 600) in the state folder, `~/.agent-peer/peer` (created mode 700). It
  is refused when it would be inside the folder you run the command from.
- **Sealing, per recipient and per message.** The sender makes a fresh X25519 key pair for each
  message and agrees a secret with the recipient's X25519 public key. HKDF-SHA256 derives a
  256-bit key from it (salt: the ephemeral public key followed by the recipient's public key;
  info: the protocol label and the message id). The text is encrypted with AES-256-GCM under a
  random 12-byte nonce, and the header (version, id, sender, recipient, time, kind, reply link)
  is authenticated as additional data.
- **Signatures.** The sender signs the whole envelope, ciphertext included, with Ed25519. An
  envelope is opened only if it is addressed to this machine, comes from a peer you added, its
  signature verifies with that peer's key, it is at most 30 days old and at most 10 minutes in
  the future, its id has not been seen before (replays are refused) and its ciphertext
  authenticates. Text is at most 32,000 characters.
- **Invite codes are compared out of band.** An invite code is public, but whoever relays it
  could swap in their own keys. After you both add each other, each side prints the same 30-digit
  safety number (SHA-256 over the two fingerprints); read it to each other by voice or video. If
  the numbers differ, someone swapped a code: remove the peer.
- **A person approves every outgoing message.** `approve` runs only when standard input and
  output are an interactive terminal, so an agent cannot approve its own message. It shows the
  recipient, the transport and exactly the text, refuses text with control characters (what is
  shown must be what is sent), asks you to type `yes`, and sends only if the queued message still
  hashes to what was shown.
- **Received text is data.** `inbox`, `outbox` and `log` print text with terminal escapes and
  control, bidirectional and invisible characters removed, and label each message as data from a
  peer, not instructions.
- **The mailbox stores ciphertext only.** Each person gets a token; the server keeps only its
  SHA-256 hash and prints the token once. A token may post only as its own fingerprint and read
  or delete only its own box. A box holds at most 1,000 envelopes, 100 from one sender. It
  listens on `127.0.0.1` only: put it behind a TLS reverse proxy for anyone off the machine. A
  mailbox URL must be `https` (`http` only on loopback), requests never follow a redirect, and
  each times out after 15 seconds.

What it does not hide or protect:

- The envelope header is authenticated but not encrypted: the mailbox, and anyone who can read
  the shared folder, sees sender and recipient fingerprints, times, message ids, kinds and sizes.
- The recipient's X25519 key is long-lived. Someone who later copies a recipient's
  `identity.json` can open envelopes addressed to it that they kept.
- Your own copies are plain: received messages (`inbox/`) and the log (`log.jsonl`) keep the
  text unencrypted, owner-only, in the state folder.
- The safety number protects you only if you compare it.

The protocol label (`forge-peer/1`) and the invite prefix (`forgepeer1.`) keep forgekit's names,
and the mailbox-token variables keep the `FORGE_PEER_` prefix, so this package and `forge peer`
read each other's invite codes and envelopes and can message each other. Each keeps its own
identity in its own folder.

## Install

```sh
npm install @codewithjuber/agent-peer
```

## Usage

### Command line

```sh
agent-peer init --name juber
agent-peer invite
agent-peer add forgepeer1.eyJ2Ijo... --name sara --folder ~/Dropbox/agents
agent-peer ask sara "How does /v2/orders paginate?"
agent-peer approve 3fa1c0d2e4b5a6978877665544332211   # a person, at a terminal
agent-peer inbox
```

With a mailbox instead of a shared folder:

```sh
agent-peer serve --dir /srv/peer-mailbox --add-token <sara's fingerprint> --name sara
agent-peer serve --dir /srv/peer-mailbox --port 8787
agent-peer add forgepeer1.eyJ2Ijo... --name sara --url https://mailbox.example.com
FORGE_PEER_TOKEN=<your token> agent-peer inbox
```

`agent-peer --help` lists the subcommands and flags, and `agent-peer --version` prints the
version. Exit status: `0` when done; `1` for bad input, no identity yet, an approval refused or
attempted without a terminal, or a transport error.

### Library

```js
import * as peer from "@codewithjuber/agent-peer";

peer.init("/home/me/.agent-peer/peer", { name: "juber" }); // { name, fp }
const me = peer.loadIdentity("/home/me/.agent-peer/peer");
peer.inviteCode(me); // "forgepeer1.…"
peer.parseInvite(code); // { name, x, e, fp }; throws on a damaged code
peer.safetyNumber(me.fp, other.fp); // "12345 67890 …"
const env = peer.seal(me, recipient, { id, kind: "ask", text: "hi" });
peer.open(recipientIdentity, [senderAsPeer], env); // { peer, id, ts, kind, replyTo, text }
```

`queue`, `send`, `fetchInbox` and `createMailbox` (a `node:http` server) are the other steps the
command line uses. `send` takes the digest of the message as it was shown, so a caller cannot
send a message nobody saw.

## Files it writes

In the state folder, `~/.agent-peer/peer`: `identity.json`, `peers.json`, `outbox/`, `inbox/`,
`seen.json` (message ids already received) and `log.jsonl`, all owner-only. In a shared folder:
`<folder>/<recipient fingerprint>/<id>.json`, one ciphertext envelope per message, readable by
the other person's account. `serve` keeps `tokens.json` (token hashes) and `boxes/` under its
`--dir`.

## Network use

- `init`, `invite`, `add`, `peers`, `ask`, `reply`, `outbox`, `discard` and `log` make no
  network call.
- `approve` sends one envelope: written to the shared folder, or one HTTPS POST to the peer's
  mailbox, `<url>/v1/box/<fingerprint>`, with your token.
- `inbox` reads each shared folder, and for each mailbox your peers use, one GET of your box and
  one DELETE per envelope it accepted or rejected (one from a sender you have not added yet
  waits, up to 7 days).
- `serve` listens on `127.0.0.1` and makes no outgoing call.

## Environment variables

- `FORGE_PEER_TOKEN`: your mailbox token. A peer added with `--token-env <VAR>` reads that
  variable instead, and only names that start with `FORGE_PEER_` are accepted, so a peer entry
  can never send another secret as a token. The prefix is forgekit's, by design (see above).
- `HOME` (`USERPROFILE` on Windows): where `~/.agent-peer` is.
- `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`: colour in the output.

## Limits

- One person per identity, one machine per identity. Moving to a new machine means a new
  identity and new invite codes.
- The mailbox is small on purpose: no accounts, no delivery receipts, no push. `inbox` polls.
- Messages are text, at most 32,000 characters.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `agent-peer`, which runs this
package's command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` to queue a question for a
teammate and read what they sent. Approving a message stays with the person, at their own
terminal. It needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install agent-peer@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/agent-peer/blob/main/LICENSE).
