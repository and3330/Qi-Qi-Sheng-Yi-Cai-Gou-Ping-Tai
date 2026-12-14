import { departmentLabel, isProjectEnded, projectLabel } from "@/lib/select-options";

/**
 * 列表、報表上「依專案／部門篩選」的選項（老闆 2026-12-04）：
 * 平常只需要看到現在在用的；停用、已結束的收到最下面一組，要查以前的資料時才去選。
 */
type Project = { id: number | string; name: string; isActive?: boolean | null; status?: string | null; startDate?: string | null; endDate?: string | null };
type Department = { id: number | string; name: string; isActive?: boolean | null };

const projectCurrent = (p: Project) => p.isActive !== false && !isProjectEnded(p) && p.status !== "Completed" && p.status !== "Cancelled";

export function ProjectFilterOptions({ projects }: { projects: readonly Project[] | null | undefined }) {
  const list = Array.isArray(projects) ? projects : [];
  const old = list.filter(p => !projectCurrent(p));
  return (
    <>
      {list.filter(projectCurrent).map(p => <option key={p.id} value={p.id}>{projectLabel(p)}</option>)}
      {old.length > 0 && (
        <optgroup label="已停用／已結束">
          {old.map(p => <option key={p.id} value={p.id}>{projectLabel(p)}</option>)}
        </optgroup>
      )}
    </>
  );
}

export function DepartmentFilterOptions({ departments }: { departments: readonly Department[] | null | undefined }) {
  const list = Array.isArray(departments) ? departments : [];
  const old = list.filter(d => d.isActive === false);
  return (
    <>
      {list.filter(d => d.isActive !== false).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
      {old.length > 0 && (
        <optgroup label="已停用">
          {old.map(d => <option key={d.id} value={d.id}>{departmentLabel(d)}</option>)}
        </optgroup>
      )}
    </>
  );
}
