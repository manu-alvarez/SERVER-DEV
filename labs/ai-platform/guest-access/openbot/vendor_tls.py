"""Private TLS passthrough to exact OpenBot account/signaling destinations."""
import asyncio
import ipaddress
import socket
import struct

VENDOR = frozenset(("api.openbot.run", "signal.openbot.run"))
MAX_HELLO = 16384
SLOTS = asyncio.Semaphore(20)


def destination(record):
    """Reject missing, malformed or ambiguous clear-text ClientHello SNI."""
    def take(data, n):
        if len(data) < n:
            raise ValueError("truncated")
        return data[:n], data[n:]

    def field(data, n):
        size, rest = take(data, n)
        return take(rest, int.from_bytes(size, "big"))

    header, buf = take(record, 5)
    if header[0] != 22 or header[1] != 3 or len(buf) != int.from_bytes(header[3:], "big"):
        raise ValueError("not a TLS handshake")
    kind, buf = take(buf, 1)
    hello, extra = field(buf, 3)
    if kind != b"\x01" or extra:
        raise ValueError("not a single ClientHello")
    _, hello = take(hello, 34)
    for n in (1, 2, 1):  # Session identifier, cipher suites, compression.
        _, hello = field(hello, n)
    extensions, extra = field(hello, 2)
    if extra:
        raise ValueError("trailing data")
    names = []
    while extensions:
        typ, extensions = take(extensions, 2)
        ext, extensions = field(extensions, 2)
        if typ == b"\0\0":
            entries, extra = field(ext, 2)
            if extra:
                raise ValueError("invalid name extension")
            typ, entries = take(entries, 1)
            raw, entries = field(entries, 2)
            if typ != b"\0" or entries:
                raise ValueError("ambiguous name")
            names.append(raw.decode("ascii").lower())
    if len(names) != 1 or names[0] not in VENDOR:
        raise ValueError("destination not allowed")
    return names[0]


async def resolve_public(name):
    addresses = await asyncio.get_running_loop().getaddrinfo(
        name, 443, family=socket.AF_INET, type=socket.SOCK_STREAM
    )
    for entry in addresses:
        address = entry[4][0]
        if ipaddress.ip_address(address).is_global:
            return address
    raise OSError("no public upstream")


async def transfer(src, dst):
    while chunk := await asyncio.wait_for(src.read(65536), timeout=600):
        dst.write(chunk)
        await asyncio.wait_for(dst.drain(), timeout=20)


async def client(reader, writer):
    if SLOTS.locked():
        writer.close()
        return
    remote = None
    tasks = set()
    async with SLOTS:
        try:
            async with asyncio.timeout(8):
                head = await reader.readexactly(5)
                length = struct.unpack("!H", head[3:])[0]
                if not 4 <= length <= MAX_HELLO:
                    return
                record = head + await reader.readexactly(length)
                upstream = await resolve_public(destination(record))
                source, remote = await asyncio.open_connection(upstream, 443)
                remote.write(record)
                await remote.drain()
            tasks = {asyncio.create_task(transfer(reader, remote)), asyncio.create_task(transfer(source, writer))}
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        except (ValueError, OSError, EOFError, TimeoutError):
            pass
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            writer.close()
            if remote is not None:
                remote.close()


async def main():
    async with await asyncio.start_server(client, "0.0.0.0", 443, limit=65536) as server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
