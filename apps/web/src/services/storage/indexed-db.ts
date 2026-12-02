export async function openAtlasDatabase(
  indexed: IDBFactory,
  name: string,
  version: number,
  upgrade: (db: IDBDatabase, transaction: IDBTransaction) => void,
) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexed.open(name, version);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (request.transaction) upgrade(request.result, request.transaction);
    };
    request.onerror = () =>
      reject(request.error ?? new Error("无法打开本机存储"));
    request.onblocked = () => {
      blocked = true;
      reject(new Error("本机存储正被旧页面使用，请关闭后重试"));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}
