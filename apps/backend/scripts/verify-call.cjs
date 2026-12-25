/** Are the tokens the service mints actually accepted by LiveKit? */
const { AccessToken, RoomServiceClient } = require('livekit-server-sdk')
const { randomBytes } = require('node:crypto')

const URL_WS = 'ws://127.0.0.1:7880'
const URL_HTTP = 'http://127.0.0.1:7880'
const KEY = 'devkey', SECRET = 'devsecret'

let fail = 0
const ok = (n, c, g) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : `  -> ${JSON.stringify(g)}`}`); if (!c) fail++ }

// Mirrors CallService exactly.
const newRoom = () => `call-${randomBytes(9).toString('base64url')}`
async function guestToken(room, name) {
  const at = new AccessToken(KEY, SECRET, { identity: `guest-${randomBytes(6).toString('hex')}`, name, ttl: '6h' })
  at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, roomAdmin: false, roomCreate: false })
  return at.toJwt()
}
async function hostToken(room) {
  const at = new AccessToken(KEY, SECRET, { identity: `host-${randomBytes(6).toString('hex')}`, name: 'Production', ttl: '12h' })
  at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, roomAdmin: true })
  return at.toJwt()
}

(async () => {
  const room = newRoom()
  ok('a room name is unguessable', room.length > 14 && /^call-[A-Za-z0-9_-]+$/.test(room), room)

  const g = await guestToken(room, 'Amina')
  ok('the guest token is a JWT, not a random string', g.split('.').length === 3, g.slice(0, 24))

  const claims = JSON.parse(Buffer.from(g.split('.')[1], 'base64url').toString())
  ok('it is signed for this API key', claims.iss === KEY, claims.iss)
  ok('it grants join on this room only', claims.video?.room === room && claims.video?.roomJoin === true, claims.video)
  ok('a guest may publish and subscribe', claims.video?.canPublish && claims.video?.canSubscribe, claims.video)
  ok('but is NOT an admin', !claims.video?.roomAdmin, claims.video)
  ok('and cannot create other rooms', !claims.video?.roomCreate, claims.video)
  ok('the display name is carried', claims.name === 'Amina', claims.name)
  ok('it expires', typeof claims.exp === 'number' && claims.exp > Date.now() / 1000, claims.exp)

  const h = await hostToken(room)
  const hc = JSON.parse(Buffer.from(h.split('.')[1], 'base64url').toString())
  ok('the host token IS an admin', hc.video?.roomAdmin === true, hc.video)

  // The real test: does the server accept it?
  const svc = new RoomServiceClient(URL_HTTP, KEY, SECRET)
  await svc.createRoom({ name: room, emptyTimeout: 60 })
  const rooms = await svc.listRooms()
  ok('LiveKit created the room', rooms.some(r => r.name === room), rooms.map(r => r.name))

  // Join as a guest using ONLY the minted token, as a browser would.
  const { RoomServiceClient: _ } = {}
  const res = await fetch(`${URL_HTTP}/rtc/validate?access_token=${g}`)
  const body = await res.text()
  ok('LiveKit accepts the guest token', res.status === 200, { status: res.status, body: body.slice(0, 120) })

  // A token signed with the wrong secret must be refused.
  const bad = new AccessToken(KEY, 'wrong-secret', { identity: 'x', ttl: '1h' })
  bad.addGrant({ room, roomJoin: true })
  const badRes = await fetch(`${URL_HTTP}/rtc/validate?access_token=${await bad.toJwt()}`)
  ok('and refuses one signed with the wrong secret', badRes.status !== 200, badRes.status)

  // A token for another room must not open this one.
  const other = await guestToken(newRoom(), 'Mallory')
  const oc = JSON.parse(Buffer.from(other.split('.')[1], 'base64url').toString())
  ok('a token for another room names that room, not this one', oc.video.room !== room)

  await svc.deleteRoom(room)
  console.log(fail === 0 ? '\nCall tokens verified against a real LiveKit server.' : `\n${fail} failed.`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('ERROR', e.message); process.exit(1) })
