import { createSocket } from 'node:dgram';

const MAC_PATTERN = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;

export function isValidMac(mac: string): boolean {
  return MAC_PATTERN.test(mac);
}

export function createMagicPacket(mac: string): Buffer {
  if (!isValidMac(mac)) {
    throw new Error(`Invalid MAC address: ${mac}`);
  }
  const macBytes = Buffer.from(mac.replace(/[:-]/g, ''), 'hex');
  const packet = Buffer.alloc(6 + 16 * macBytes.length, 0xff);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * macBytes.length);
  }
  return packet;
}

/**
 * Sends a Wake-on-LAN magic packet to the given broadcast address (UDP port 9).
 */
export async function sendWakeOnLan(mac: string, broadcastAddress = '255.255.255.255'): Promise<void> {
  const packet = createMagicPacket(mac);
  const socket = createSocket('udp4');

  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(() => {
        socket.setBroadcast(true);
        socket.send(packet, 9, broadcastAddress, error => (error ? reject(error) : resolve()));
      });
    });
  } finally {
    socket.close();
  }
}
