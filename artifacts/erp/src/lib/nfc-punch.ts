/**
 * 碰了 NFC 貼紙之後要做什麼。
 * 沒打過卡 → 上班打卡。已上班 → 下班打卡，但剛上班不到一小時再碰一次，
 * 多半是不小心碰到，不直接打下班卡，改成顯示狀態讓本人自己按。
 */
export const NFC_MIN_MINUTES_BEFORE_AUTO_OUT = 60;

export type NfcTodayRecord = { id: number; date: string; checkIn: string | null; checkOut: string | null } | null;

export type NfcAction =
  | { kind: "in" }
  | { kind: "out"; attendanceId: number }
  | { kind: "confirm-out"; attendanceId: number; checkIn: string }
  | { kind: "done"; checkIn: string | null; checkOut: string };

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export function decideNfcAction(record: NfcTodayRecord, today: string, nowHHmm: string): NfcAction {
  if (!record || !record.checkIn) return { kind: "in" };
  if (record.checkOut) return { kind: "done", checkIn: record.checkIn, checkOut: record.checkOut };
  // 跨夜班：紀錄是昨天的，早就超過一小時
  if (record.date !== today) return { kind: "out", attendanceId: record.id };
  const elapsed = minutesOf(nowHHmm) - minutesOf(record.checkIn);
  if (elapsed >= NFC_MIN_MINUTES_BEFORE_AUTO_OUT) return { kind: "out", attendanceId: record.id };
  return { kind: "confirm-out", attendanceId: record.id, checkIn: record.checkIn };
}
