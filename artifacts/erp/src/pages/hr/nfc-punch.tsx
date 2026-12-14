import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "wouter";
import { CheckCircle2, AlertTriangle, Loader2, Nfc, Clock } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { attendanceApi } from "@/lib/api";
import { clearPostLoginPath } from "@/lib/post-login";
import { decideNfcAction } from "@/lib/nfc-punch";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

type View =
  | { kind: "working"; text: string }
  | { kind: "success"; title: string; detail: string }
  | { kind: "confirm-out"; attendanceId: number; checkIn: string }
  | { kind: "error"; text: string };

const taipei = (options: Intl.DateTimeFormatOptions, locale: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: "Asia/Taipei", ...options }).format(new Date());
const todayStr = () => taipei({ year: "numeric", month: "2-digit", day: "2-digit" }, "en-CA");
const nowHHmm = () => taipei({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, "en-GB");

const freshLocation = (): Promise<string | undefined> =>
  new Promise(resolve => {
    if (!navigator.geolocation) { resolve(undefined); return; }
    navigator.geolocation.getCurrentPosition(
      p => resolve(`${p.coords.latitude.toFixed(6)},${p.coords.longitude.toFixed(6)}`),
      () => resolve(undefined),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  });

/** 碰辦公室 NFC 貼紙後開啟的頁面：自動完成上班或下班打卡 */
export default function NfcPunchPage() {
  const { token = "" } = useParams<{ token: string }>();
  const { user } = useAuth();
  const employeeId = user?.employeeId ?? null;
  const [view, setView] = useState<View>({ kind: "working", text: "正在確認今天的打卡狀態…" });
  const started = useRef(false);

  const punchIn = useCallback(async (empId: number) => {
    setView({ kind: "working", text: "正在取得位置並打上班卡…" });
    const result = await attendanceApi.clockIn(empId, await freshLocation(), undefined, token);
    setView({
      kind: "success",
      title: "上班打卡成功",
      detail: result.lateMinutes > 0 ? `${result.checkIn}，遲到 ${result.lateMinutes} 分鐘` : `${result.checkIn}，準時`,
    });
  }, [token]);

  const punchOut = useCallback(async (attendanceId: number) => {
    setView({ kind: "working", text: "正在取得位置並打下班卡…" });
    const result = await attendanceApi.clockOut(attendanceId, await freshLocation(), undefined, token);
    const parts = [
      `${result.checkOut}`,
      `工作 ${Number(result.workingHours).toFixed(1)} 小時`,
      result.earlyLeaveMinutes > 0 ? `早退 ${result.earlyLeaveMinutes} 分鐘` : null,
      result.overtimeHours > 0 ? `加班 ${result.overtimeHours} 小時` : null,
    ].filter(Boolean);
    setView({ kind: "success", title: "下班打卡成功", detail: parts.join("，") });
  }, [token]);

  const run = useCallback(async () => {
    if (!employeeId) return;
    try {
      setView({ kind: "working", text: "正在確認今天的打卡狀態…" });
      const { record } = await attendanceApi.todayState(employeeId, todayStr());
      const action = decideNfcAction(record, todayStr(), nowHHmm());
      if (action.kind === "in") await punchIn(employeeId);
      else if (action.kind === "out") await punchOut(action.attendanceId);
      else if (action.kind === "confirm-out") setView(action);
      else setView({ kind: "success", title: "今天已經打完卡了", detail: `${action.checkIn ?? ""} - ${action.checkOut}` });
    } catch (e: any) {
      setView({ kind: "error", text: e?.message || "打卡失敗，請再試一次" });
    }
  }, [employeeId, punchIn, punchOut]);

  useEffect(() => {
    clearPostLoginPath();
    // 只自動打一次：畫面重繪或開發模式重跑都不能重複送出
    if (started.current || !employeeId) return;
    started.current = true;
    void run();
  }, [employeeId, run]);

  const confirmOut = async (attendanceId: number) => {
    try { await punchOut(attendanceId); }
    catch (e: any) { setView({ kind: "error", text: e?.message || "打卡失敗，請再試一次" }); }
  };

  return (
    <div className="max-w-md mx-auto py-8 px-4" data-testid="nfc-punch">
      <Card>
        <CardContent className="p-6 flex flex-col items-center text-center gap-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Nfc className="h-4 w-4" /> NFC 貼紙打卡
          </div>

          {!employeeId ? (
            <>
              <AlertTriangle className="h-12 w-12 text-amber-500" />
              <p className="text-base font-medium">這個帳號還沒綁定員工，不能打卡</p>
              <p className="text-sm text-muted-foreground">請聯絡管理員把帳號綁到您的員工資料。</p>
            </>
          ) : view.kind === "working" ? (
            <>
              <Loader2 className="h-12 w-12 animate-spin text-blue-600" />
              <p className="text-base" aria-live="polite">{view.text}</p>
            </>
          ) : view.kind === "success" ? (
            <>
              <CheckCircle2 className="h-14 w-14 text-green-600" />
              <p className="text-xl font-semibold" data-testid="nfc-result" aria-live="polite">{view.title}</p>
              <p className="text-sm text-muted-foreground">{view.detail}</p>
            </>
          ) : view.kind === "confirm-out" ? (
            <>
              <Clock className="h-12 w-12 text-blue-600" />
              <p className="text-xl font-semibold">已在 {view.checkIn} 上班打卡</p>
              <p className="text-sm text-muted-foreground">上班不到一小時，所以沒有自動打下班卡。真的要下班請按下面的按鈕。</p>
              <Button className="w-full h-12 text-base" onClick={() => confirmOut(view.attendanceId)} data-testid="nfc-confirm-out">
                現在下班打卡
              </Button>
            </>
          ) : (
            <>
              <AlertTriangle className="h-12 w-12 text-red-500" />
              <p className="text-base font-medium text-red-700" role="alert" data-testid="nfc-error">{view.text}</p>
              <Button className="w-full h-12 text-base" onClick={() => void run()}>再試一次</Button>
            </>
          )}

          <Link href="/hr/clock-in" className="text-sm text-blue-600 underline underline-offset-2 py-2">
            到打卡頁看出勤紀錄
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
