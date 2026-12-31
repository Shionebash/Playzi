import test from "node:test";
import assert from "node:assert/strict";

function setupDom() {
  const bodyEl = { innerHTML: "" };
  const pillEl = { replaceWith() {} };
  const modalRoot = {
    innerHTML: "",
    querySelector: () => null,
  };
  const _mkEl = () => ({
    innerHTML: "",
    textContent: "",
    className: "",
    firstElementChild: pillEl,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    addEventListener() {},
    appendChild() {},
    remove() {},
  });
  const toastEl = {
    classList: { add() {}, remove() {} },
    style: {},
    textContent: "",
    querySelectorAll: () => [],
    querySelector: () => null,
    appendChild() {},
    insertAdjacentHTML() {},
  };

  globalThis.window = new EventTarget();
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#ff4d8d" });
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: {},
    createElement: _mkEl,
    querySelector: (s) => {
      if (s === "#toast") return toastEl;
      return null;
    },
    querySelectorAll: () => [],
    getElementById: (id) => {
      if (id === "localServerInfoBody") return bodyEl;
      if (id === "localServerStatusPill") return pillEl;
      if (id === "modalRoot") return modalRoot;
      return null;
    },
    body: { classList: { contains: () => false, toggle: () => false, add() {}, remove() {} } },
  });

  return { bodyEl, modalRoot, toastEl };
}

test("Connect v2 panel renders pending pairings, devices, discovery peers, and executes management actions", async () => {
  const { bodyEl, modalRoot } = setupDom();
  const { api } = await import("../static/js/api.js");
  const { state } = await import("../static/js/state.js");
  const {
    onLocalServerPairingRequested,
    respondPairingRequest,
    revokePairedDevice,
    scanLocalServerPeers,
    updatePairedDeviceRole,
  } = await import("../static/js/local_server.js");
  const { refreshLocalServerConfigPanel } = await import("../static/js/views/library.js");

  const calls = [];
  api.get = async (path) => {
    calls.push(["GET", path]);
    if (path === "/api/local-server/devices") {
      return {
        devices: [
          {
            deviceId: "dev-pixel-9",
            name: "Pixel 9",
            role: "contributor",
            connected: true,
            revoked: false,
          },
        ],
        pendingPairings: [
          {
            requestId: "pair-1",
            deviceId: "dev-ipad",
            name: "iPad Sala",
            requestedRole: "viewer",
            peerIp: "192.168.1.50",
          },
        ],
        discoveryActive: true,
        discoveredPeers: [
          { instanceId: "inst-2", name: "Laptop Estudio", url: "http://192.168.1.88:38421" },
        ],
      };
    }
    throw new Error(`Unexpected GET ${path}`);
  };
  api.post = async (path, body) => {
    calls.push(["POST", path, body]);
    if (path === "/api/local-server/pair/respond") {
      return {
        ok: true,
        devices: [
          { deviceId: "dev-pixel-9", name: "Pixel 9", role: "contributor", connected: true, revoked: false },
          { deviceId: "dev-ipad", name: "iPad Sala", role: body.role, connected: false, revoked: false },
        ],
        pendingPairings: [],
      };
    }
    if (path === "/api/local-server/devices/role") {
      return {
        ok: true,
        devices: [
          { deviceId: "dev-pixel-9", name: "Pixel 9", role: body.role, connected: true, revoked: false },
        ],
      };
    }
    if (path === "/api/local-server/devices/revoke") {
      return {
        ok: true,
        revoked: true,
        devices: [
          { deviceId: "dev-pixel-9", name: "Pixel 9", role: "controller", connected: false, revoked: true },
        ],
      };
    }
    if (path === "/api/local-server/discovery/scan") {
      return {
        ok: true,
        active: true,
        peers: [
          { instanceId: "inst-2", name: "Laptop Estudio", url: "http://192.168.1.88:38421" },
        ],
      };
    }
    throw new Error(`Unexpected POST ${path}`);
  };

  state.localServer = {
    enabled: true,
    running: true,
    lanEnabled: true,
    discoveryEnabled: true,
    discoveryActive: true,
    port: 38421,
    lanIp: "192.168.1.10",
    pin: "123456",
    obsOverlayUrl: "http://127.0.0.1:38421/obs/overlay",
    obsMascotUrl: "http://127.0.0.1:38421/obs/mascot",
    nowPlayingUrl: "http://127.0.0.1:38421/api/now-playing",
    remoteUrl: "http://192.168.1.10:38421/remote?token=123456",
    connectedClients: 1,
  };
  state.localServerDevices = [
    { deviceId: "dev-pixel-9", name: "Pixel 9", role: "contributor", connected: true, revoked: false },
  ];
  state.localServerPendingPairings = [
    { requestId: "pair-1", deviceId: "dev-ipad", name: "iPad Sala", requestedRole: "viewer", peerIp: "192.168.1.50" },
  ];
  state.localServerPeers = [
    { instanceId: "inst-2", name: "Laptop Estudio", url: "http://192.168.1.88:38421" },
  ];

  refreshLocalServerConfigPanel();
  assert.match(bodyEl.innerHTML, /Solicitudes pendientes \(1\)/);
  assert.match(bodyEl.innerHTML, /iPad Sala/);
  assert.match(bodyEl.innerHTML, /Pixel 9/);
  assert.match(bodyEl.innerHTML, /Conectado/);
  assert.match(bodyEl.innerHTML, /data-connect-device-revoke="dev-pixel-9"/);
  assert.match(bodyEl.innerHTML, /Laptop Estudio/);
  assert.match(bodyEl.innerHTML, /Buscar equipos en LAN/);
  assert.match(bodyEl.innerHTML, /Continuar aquí desde otro Playzi/);

  // Global pairing approval prompt opens when modalRoot is empty
  onLocalServerPairingRequested({
    requestId: "pair-2",
    deviceId: "dev-phone-2",
    name: "Galaxy S25",
    peerIp: "192.168.1.60",
  });
  assert.match(modalRoot.innerHTML, /Galaxy S25/);
  assert.match(modalRoot.innerHTML, /data-connect-pair-respond="pair-2"/);

  // Actions update state and call expected routes
  await respondPairingRequest("pair-1", true, "controller");
  assert.equal(state.localServerPendingPairings.some((p) => p.requestId === "pair-1"), false);
  assert.equal(state.localServerDevices.length, 2);

  await updatePairedDeviceRole("dev-pixel-9", "controller");
  assert.equal(state.localServerDevices[0].role, "controller");

  await revokePairedDevice("dev-pixel-9");
  assert.equal(state.localServerDevices[0].revoked, true);

  await scanLocalServerPeers();
  assert.equal(state.localServerPeers.length, 1);

  assert.deepEqual(
    calls.map((c) => `${c[0]} ${c[1]}`),
    [
      "POST /api/local-server/pair/respond",
      "POST /api/local-server/devices/role",
      "POST /api/local-server/devices/revoke",
      "POST /api/local-server/discovery/scan",
    ],
  );
});
