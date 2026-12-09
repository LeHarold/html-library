const crcTable = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}

export function htmlArchive(books) {
  if (books.length > 65535) throw new Error('這個 ZIP 格式最多可打包 65,535 個檔案');
  const encoder = new TextEncoder();
  const files = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const [index, book] of books.entries()) {
    const filename = (index + 1) + ' - ' + book.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) + '.html';
    const name = encoder.encode(filename);
    const payload = encoder.encode(book.html);
    const checksum = crc32(payload);
    const time = new Date(book.updated);
    const dateBits = Number.isFinite(time.getTime()) ? ((Math.max(1980, Math.min(2107, time.getFullYear())) - 1980) << 9) | ((time.getMonth() + 1) << 5) | time.getDate() : 33;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(12, dateBits, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, payload.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    central.set(local.subarray(4, 30), 6);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    offset += local.length + payload.length;
    directorySize += central.length;
    if (offset + directorySize + 22 >= 0xffffffff) throw new Error('ZIP 超過 4 GiB，請分批匯出');
    files.push(local, payload);
    directory.push(central);
  }
  const end = new ArrayBuffer(22);
  const ev = new DataView(end);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, books.length, true);
  ev.setUint16(10, books.length, true);
  ev.setUint32(12, directorySize, true);
  ev.setUint32(16, offset, true);
  return [...files, ...directory, end];
}
