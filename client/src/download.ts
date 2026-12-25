// 统一下载 helper：图谱 PNG/JSON、案例库 CSV、健康度 JSON、特征集 JSON 共用。
// 实测修正点：
// - <a> 先挂到 DOM 再 click（Firefox 等浏览器对游离节点的 download 点击会忽略）
// - object URL 延迟回收（立即 revoke 在部分浏览器会取消刚触发的下载）
// - CSV 带 UTF-8 BOM，Excel 打开中文不乱码

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadText(name: string, text: string, mime: string): void {
  downloadBlob(name, new Blob([text], { type: mime }));
}

/** CSV 导出：BOM + CRLF + 全字段引号转义，Excel/WPS 直接打开不乱码不错列。 */
export function downloadCsv(name: string, rows: (string | number)[][]): void {
  const body = rows
    .map((row) => row.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(","))
    .join("\r\n");
  downloadBlob(name, new Blob(["\uFEFF" + body], { type: "text/csv;charset=utf-8" }));
}
