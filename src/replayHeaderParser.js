const crypto = require('crypto');

const REPLAY_NAME_MARKER = Buffer.concat([
  Buffer.from([11, 0, 0, 0]),
  Buffer.from('ReplayName\0', 'ascii'),
  Buffer.from([12, 0, 0, 0]),
  Buffer.from('StrProperty\0', 'ascii'),
]);

function normalizeDesktopRlId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0) return null;
  const plat = trimmed.slice(0, colonIdx).toLowerCase();
  if (!/^[a-z]{2,10}$/.test(plat)) {
    return null;
  }
  let val = trimmed.slice(colonIdx + 1).trim();
  if (val.toLowerCase().startsWith('id:')) val = val.slice(3).trim();
  if (!val || val === '0' || /^\*+$/.test(val) || /^temp-\*+$/i.test(val)) return null;
  const isUuidLike =
    /^[0-9a-f]{32}$/i.test(val) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
  const normVal = isUuidLike ? val.toLowerCase().replace(/-/g, '') : val;
  return (plat + ':' + normVal).slice(0, 96);
}

function mapPlat(rawPlat) {
  const s = String(rawPlat || '').toLowerCase();
  if (s.includes('steam')) return 'steam';
  if (s.includes('ps4') || s.includes('ps5') || s.includes('psn') || s.includes('playstation')) return 'psn';
  if (s.includes('dingo') || s.includes('xbox') || s.includes('xbl')) return 'xbl';
  if (s.includes('nnx') || s.includes('switch') || s.includes('nintendo')) return 'switch';
  return 'pc';
}

function parseReplayNameFromHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) return '';
  let headerLimit = buf.length;
  try {
    const headerSize = buf.readInt32LE(0);
    if (headerSize > 64 && headerSize < 2000000) {
      headerLimit = Math.min(buf.length, headerSize + 256);
    }
  } catch {
    headerLimit = buf.length;
  }
  const scanArea = buf.subarray(0, Math.min(headerLimit, 262144));
  const idx = scanArea.indexOf(REPLAY_NAME_MARKER);
  if (idx < 0) return '';

  const metaOffset = idx + REPLAY_NAME_MARKER.length;
  if (metaOffset + 12 > scanArea.length) return '';

  const valSize = scanArea.readUInt32LE(metaOffset);
  const valSizeHi = scanArea.readUInt32LE(metaOffset + 4);
  if (valSizeHi !== 0 || valSize < 4 || valSize > 1024) return '';

  const tryReadFString = (strOffset) => {
    if (strOffset + 4 > scanArea.length) return null;
    const rawLen = scanArea.readInt32LE(strOffset);
    if (rawLen === 0) return { text: '', totalBytes: 4 };
    if (rawLen > 0 && rawLen <= 512) {
      const end = strOffset + 4 + rawLen;
      if (end > scanArea.length) return null;
      const text = scanArea.subarray(strOffset + 4, end).toString('utf8').replace(/\0+$/g, '');
      return { text, totalBytes: 4 + rawLen };
    }
    if (rawLen < 0 && -rawLen <= 512) {
      const byteLen = -rawLen * 2;
      const end = strOffset + 4 + byteLen;
      if (end > scanArea.length) return null;
      const text = scanArea.subarray(strOffset + 4, end).toString('utf16le').replace(/\0+$/g, '');
      return { text, totalBytes: 4 + byteLen };
    }
    return null;
  };

  for (const offsetCandidate of [metaOffset + 8, metaOffset + 12]) {
    const parsed = tryReadFString(offsetCandidate);
    if (parsed && parsed.totalBytes === valSize) {
      return parsed.text.trim();
    }
  }
  const fallbackParsed = tryReadFString(metaOffset + 8);
  return fallbackParsed ? fallbackParsed.text.trim() : '';
}

function parseFullReplayHeaderLocal(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) return null;
  try {
    let offset = 0;
    const readInt32 = () => {
      if (offset + 4 > buf.length) throw new Error('EOF');
      const v = buf.readInt32LE(offset);
      offset += 4;
      return v;
    };
    const readUInt32 = () => {
      if (offset + 4 > buf.length) throw new Error('EOF');
      const v = buf.readUInt32LE(offset);
      offset += 4;
      return v;
    };
    const readFloat32 = () => {
      if (offset + 4 > buf.length) throw new Error('EOF');
      const v = buf.readFloatLE(offset);
      offset += 4;
      return v;
    };
    const readUInt64Str = () => {
      if (offset + 8 > buf.length) throw new Error('EOF');
      const v = buf.readBigUInt64LE(offset).toString();
      offset += 8;
      return v;
    };
    const readFString = () => {
      const len = readInt32();
      if (len === 0) return '';
      if (len > 0) {
        if (len > 65536 || offset + len > buf.length) throw new Error('Bad FString');
        const s = buf.subarray(offset, offset + len).toString('utf8').replace(/\0+$/g, '');
        offset += len;
        return s;
      }
      const charCount = -len;
      const byteLen = charCount * 2;
      if (charCount > 32768 || offset + byteLen > buf.length) throw new Error('Bad UTF16 FString');
      const s = buf.subarray(offset, offset + byteLen).toString('utf16le').replace(/\0+$/g, '');
      offset += byteLen;
      return s;
    };

    const headerSize = readInt32();
    if (headerSize < 64 || headerSize > 2000000) return null;
    readUInt32();
    const engineVer = readInt32();
    const licenseeVer = readInt32();
    if (engineVer >= 868 && licenseeVer >= 18) {
      readInt32();
    }
    readFString();

    const headerEnd = Math.min(buf.length, headerSize + 128);
    const readPropertyMap = (depth) => {
      if (depth > 4) return {};
      const props = {};
      let safety = 0;
      while (offset < headerEnd && safety < 250) {
        safety++;
        const propName = readFString();
        if (!propName || propName === 'None') break;
        const propType = readFString();
        const propSize = readInt32();
        readInt32();
        if (propSize < 0 || propSize > 524288) break;

        if (propType === 'IntProperty') {
          props[propName] = readInt32();
        } else if (propType === 'FloatProperty') {
          props[propName] = readFloat32();
        } else if (propType === 'StrProperty' || propType === 'NameProperty') {
          props[propName] = readFString();
        } else if (propType === 'BoolProperty') {
          if (offset + 1 > buf.length) break;
          props[propName] = buf[offset] !== 0;
          offset += 1;
        } else if (propType === 'QWordProperty') {
          props[propName] = readUInt64Str();
        } else if (propType === 'ByteProperty') {
          const enumType = readFString();
          if (enumType.startsWith('OnlinePlatform_')) {
            props[propName] = enumType;
          } else {
            const enumVal = readFString();
            props[propName] = enumVal || enumType;
          }
        } else if (propType === 'StructProperty') {
          readFString();
          if (propSize > 0 && offset + propSize <= buf.length) {
            offset += propSize;
          }
        } else if (propType === 'ArrayProperty') {
          const count = readInt32();
          if (count < 0 || count > 128) {
            offset += Math.max(0, propSize - 4);
          } else {
            const items = [];
            for (let i = 0; i < count; i++) {
              items.push(readPropertyMap(depth + 1));
            }
            props[propName] = items;
          }
        } else {
          offset += propSize;
        }
      }
      return props;
    };

    const headerProps = readPropertyMap(0);

    const teamSize = typeof headerProps.TeamSize === 'number' ? headerProps.TeamSize : 2;
    const matchType = String(headerProps.MatchType || '').toLowerCase();
    const mapName = String(headerProps.MapName || '');
    const mapLower = mapName.toLowerCase();
    let playlist = 'doubles';
    if (mapLower.includes('hoops')) playlist = 'hoops';
    else if (mapLower.includes('shattershot') || mapLower.includes('dropshot')) playlist = 'dropshot';
    else if (mapLower.includes('snow') || mapLower.includes('hockey')) playlist = 'snowday';
    else if (matchType.includes('tournament')) playlist = 'tournament';
    else if (matchType.includes('casual') || matchType.includes('unranked')) playlist = 'casual';
    else if (teamSize === 1) playlist = 'duel';
    else if (teamSize === 3) playlist = 'standard';

    const blueGoals = typeof headerProps.Team0Score === 'number' ? headerProps.Team0Score : 0;
    const orangeGoals = typeof headerProps.Team1Score === 'number' ? headerProps.Team1Score : 0;
    const winningTeam = blueGoals !== orangeGoals ? (blueGoals > orangeGoals ? 'blue' : 'orange') : null;

    const rawStats = Array.isArray(headerProps.PlayerStats) ? headerProps.PlayerStats : [];
    const players = [];
    for (const ps of rawStats) {
      if (!ps || typeof ps !== 'object' || ps.bBot === true) continue;
      const pName = typeof ps.Name === 'string' ? ps.Name.trim() : '';
      if (!pName) continue;
      const rawPlat = mapPlat(ps.Platform);
      const rawOnlineId = ps.OnlineID !== undefined && ps.OnlineID !== null ? String(ps.OnlineID).trim() : '';
      let plat = rawPlat;
      let pid = rawOnlineId && rawOnlineId !== '0' ? rawOnlineId : undefined;
      if (pid && /^[0-9a-f]{16}$/i.test(pid)) {
        const lowHex = pid.toLowerCase();
        const bytePairs = lowHex.match(/../g);
        if (bytePairs && bytePairs.length === 8) {
          try {
            const dec = BigInt('0x' + bytePairs.reverse().join('')).toString(10);
            if (plat === 'pc') {
              plat = lowHex.endsWith('010900') ? 'xbl' : 'switch';
              pid = dec;
            } else if (plat === 'xbl' || plat === 'switch') {
              pid = dec;
            }
          } catch {
            // Keep raw OnlineID
          }
        }
      }
      const isCensoredPName = /^\*+$/.test(pName) || /^temp-\*+$/i.test(pName) || /\*{4,}/.test(pName);
      const effectivePName =
        plat === 'psn' && isCensoredPName && pid && !/^\d{10,}$/.test(pid) ? pid : pName;
      const teamKey = Number(ps.Team) === 1 ? 'orange' : 'blue';
      players.push({
        name: effectivePName,
        platform: plat,
        ...(pid ? { platformId: pid } : {}),
        team: teamKey,
        mmr: null,
        goals: typeof ps.Goals === 'number' ? ps.Goals : null,
        shots: typeof ps.Shots === 'number' ? ps.Shots : null,
        saves: typeof ps.Saves === 'number' ? ps.Saves : null,
        assists: typeof ps.Assists === 'number' ? ps.Assists : null,
        score: typeof ps.Score === 'number' ? ps.Score : null,
        ...(winningTeam ? { won: teamKey === winningTeam } : {}),
      });
    }

    let localPlayerRlId = null;
    const headerPlayerName =
      typeof headerProps.PlayerName === 'string' ? headerProps.PlayerName.trim() : '';
    if (headerPlayerName) {
      const hLower = headerPlayerName.toLowerCase();
      const matchedLocal = players.find(
        (pl) => typeof pl.name === 'string' && pl.name.trim().toLowerCase() === hLower
      );
      if (matchedLocal) {
        localPlayerRlId = normalizeDesktopRlId(
          matchedLocal.platform + ':' + (matchedLocal.platformId || matchedLocal.name)
        );
      }
    }

    const rawGuid =
      (typeof headerProps.MatchGUID === 'string' && headerProps.MatchGUID.trim()) ||
      (typeof headerProps.Id === 'string' && headerProps.Id.trim()) ||
      '';
    const matchGuid = rawGuid
      ? rawGuid.replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase().slice(0, 48)
      : crypto
          .createHash('sha256')
          .update(buf.subarray(0, Math.min(buf.length, 32768)))
          .digest('hex')
          .slice(0, 32)
          .toUpperCase();

    return {
      matchGuid,
      replayName: typeof headerProps.ReplayName === 'string' ? headerProps.ReplayName.trim() : '',
      date: typeof headerProps.Date === 'string' ? headerProps.Date : undefined,
      mapName,
      playlist,
      blueGoals,
      orangeGoals,
      players,
      localPlayerRlId,
      recorderName: headerPlayerName || null,
    };
  } catch {
    return null;
  }
}

module.exports = {
  normalizeDesktopRlId,
  mapPlat,
  parseReplayNameFromHeader,
  parseFullReplayHeaderLocal,
};
