/** Vite 환경 변수 타입 — 빌드 시 주입되는 공개 값만 선언한다. */
interface ImportMetaEnv {
  /** HTTPS 페이지에서 안내할 LAN 주소(예: http://192.168.0.53:7560) */
  readonly VITE_LAN_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
