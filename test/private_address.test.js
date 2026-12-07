// isPrivateAddress on its own: the leaf module has no imports from src/, so this file imports
// nothing else from it.
import assert from "node:assert/strict";
import test from "node:test";
import { isPrivateAddress } from "../src/private_address.js";

const all = (ips, want) => {
  for (const ip of ips) assert.equal(isPrivateAddress(ip), want, ip);
};

test("IPv4: this network, loopback, private, link-local, shared, benchmarking", () => {
  all(
    [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "10.255.255.255",
      "127.0.0.1",
      "127.255.255.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "192.168.255.255",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.255",
      "192.0.0.1",
      "192.0.2.1",
      "198.18.0.1",
      "198.19.255.255",
    ],
    true,
  );
});

test("IPv4: multicast, reserved and broadcast", () => {
  all(["224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255"], true);
});

test("IPv4: public addresses and the edges just outside each private range", () => {
  all(
    [
      "8.8.8.8",
      "1.1.1.1",
      "93.184.216.34",
      "11.0.0.1",
      "126.255.255.255",
      "128.0.0.1",
      "172.15.255.255",
      "172.32.0.1",
      "192.167.1.1",
      "192.169.0.1",
      "169.253.0.1",
      "169.255.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "198.17.0.1",
      "198.20.0.1",
      "223.255.255.255",
    ],
    false,
  );
});

test("IPv6: loopback, unspecified, unique local, link-local, site-local, multicast", () => {
  all(["::1", "::", "fc00::1", "fd00::1", "fe80::1", "febf::1", "fec0::1", "ff02::1"], true);
});

test("IPv6: public addresses", () => {
  all(["2606:4700::1111", "2001:4860:4860::8888", "2a00:1450:4001::200e"], false);
});

test("IPv6: an IPv4 address carried inside is judged as that IPv4 address", () => {
  all(
    [
      "::ffff:10.0.0.1",
      "::ffff:127.0.0.1",
      "::ffff:a9fe:a9fe", // 169.254.169.254, as URL hostnames spell it
      "::10.0.0.1", // compatible
      "64:ff9b::a00:1", // NAT64 around 10.0.0.1
      "64:ff9b:1::1", // local-use NAT64
      "2002:a00:1::", // 6to4 around 10.0.0.1
      "2002:7f00:1::", // 6to4 around 127.0.0.1
    ],
    true,
  );
  all(["::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "2002:808:808::"], false);
});

test("brackets, case and a zone id are tolerated", () => {
  all(["[::1]", "[fd00::1]", "FD00::1", "FE80::1%eth0", "::FFFF:10.0.0.1"], true);
  all(["[2606:4700::1111]", "2606:4700::1111%eth0"], false);
});

test("malformed input is never treated as public", () => {
  all(
    [
      "",
      "not an ip",
      "example.com",
      "256.1.1.1",
      "1.2.3",
      "1.2.3.4.5",
      "1.2.3.-4",
      ":::",
      "1::2::3",
      "12345::1",
      "g::1",
      "1:2:3:4:5:6:7",
      "1:2:3:4:5:6:7:8:9",
      "::ffff:999.1.1.1",
      null,
      undefined,
    ],
    true,
  );
});
