/**
 * Small helpers of the exam detail tabs, kept out of kit.tsx: the marks sheet page imports the kit
 * and has a tight size budget (perf/budget.json).
 */

/** A marks sheet's page (admins: any sheet; teachers: their own). */
export const sheetHref = (examId: string, examSubjectId: string, sectionId: string) =>
  `/exams/${examId}/sheet?subject=${examSubjectId}&section=${sectionId}`;

/** Saves rows built in the browser as a CSV file (`toCsv`: BOM, CRLF, formula-safe cells). */
export function saveCsv(csv: string, filename: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
