/**
 * A Telegram "Community" (a chat type from the newer layer that GramJS 2.26.22 doesn't know) arriving among an update's
 * chats used to make GramJS throw "Cannot cast Community to any kind of int" before it dispatched ANY update in that
 * batch, so a new alert in the same batch was missed live (the catch-up sync found it up to 2 minutes later).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import "../src/telegram/use-new-layer";
import { Api, utils } from "telegram";
import bigInt from "big-integer";
import { MemorySession } from "telegram/sessions";
import { EntityCache } from "telegram/entityCache";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const updates = require("telegram/client/updates") as { _handleUpdate(client: unknown, update: unknown): void };

const A = Api as unknown as Record<string, new (args: Record<string, unknown>) => unknown>;

function community(id: number): unknown {
  return new A.Community!({ id: bigInt(id), title: "Some community", photo: new Api.ChatPhotoEmpty(), date: 1794067081, accessHash: bigInt(7) });
}

test("GramJS gives a Community the marked id of the channel space it is addressed in", () => {
  assert.equal(utils.getPeerId(community(1234567) as never), "-1001234567");
  assert.equal(utils.getPeerId(community(1234567) as never, false), "1234567");
  const forbidden = new A.CommunityForbidden!({ id: bigInt(42), title: "Gone" });
  assert.equal(utils.getPeerId(forbidden as never), "-10042");
});

test("an update batch carrying a Community among its chats still delivers the alert in it", async () => {
  const seen: unknown[] = [];
  const client = {
    _entityCache: new EntityCache(),
    session: new MemorySession(),
    _selfInputPeer: new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) }),
    _eventBuilders: [[{ resolved: true, build: (u: unknown) => { seen.push(u); return undefined; } }, () => {}]],
  };
  const channel = new Api.Channel({ id: bigInt(1401746016), title: "Alerts", photo: new Api.ChatPhotoEmpty(), date: 1794067081, accessHash: bigInt(9) });
  const alert = new Api.UpdateNewChannelMessage({
    message: new Api.Message({ id: 77, peerId: new Api.PeerChannel({ channelId: bigInt(1401746016) }), date: 1794067081, message: "alert text" }),
    pts: 10,
    ptsCount: 1,
  });
  const batch = new Api.Updates({ updates: [alert], users: [], chats: [channel, community(555) as never], date: 1794067081, seq: 0 });
  assert.doesNotThrow(() => updates._handleUpdate(client, batch));
  await new Promise((r) => setImmediate(r));
  assert.equal(seen.length, 1);
  assert.equal(seen[0], alert);
});

test("ordinary peers keep the ids GramJS always gave them", () => {
  assert.equal(utils.getPeerId(new Api.PeerChannel({ channelId: bigInt(5) })), "-1005");
  assert.equal(utils.getPeerId(new Api.PeerChat({ chatId: bigInt(5) })), "-5");
  assert.equal(utils.getPeerId(new Api.PeerUser({ userId: bigInt(5) })), "5");
});
