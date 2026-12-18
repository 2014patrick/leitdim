// Typen für den gemeinsamen Update-Kern (electron/update/index.cjs).
// TypeScript-Apps importieren den Ordner: import { createUpdateCore } from '<…>/vendor/sphere-core/electron/update'

/** Art der Installation. 'installed' (Zenit) ist gleichbedeutend mit 'installer'. */
export type UpdateMode = 'installer' | 'portable' | 'ordner';
export type UpdateModeLabel = UpdateMode | 'installed';

export declare const CORE_VERSION: string;
/** Name der Status-Datei im Datenordner: 'update-status.json'. */
export declare const STATUS_FILE: string;
/** So lange nach dem Start des Setups gilt es als möglicherweise noch laufend (15 Minuten, ab Update 1.2.0). */
export declare const INSTALL_WINDOW_MS: number;
/** Einheitlicher Test-Schalter: '--sphere-update-test='. */
export declare const TEST_FLAG: string;
/** Umgebungsvariable, ohne die der Test-Schalter nichts tut: 'SPHERE_UPDATE_TEST_OUT'. */
export declare const TEST_ENV: string;

/** Inhalt der Status-Datei (Format v1). */
export interface UpdateStatus {
  v: 1;
  from: string | null;
  to: string | null;
  mode: string | null;
  at: number;
  state: 'started' | 'done' | 'failed';
  error?: string | null;
  cleanupDir?: string | null;
  stagingDir?: string | null;
  relaunchArgs?: string[];
  /** Pfad des gestarteten Setups (nur Installer-Art, ab Update 1.2.0). */
  file?: string;
}

/** Ergebnis des letzten Updates beim nächsten Start (die Texte macht die App). */
export interface UpdateResult {
  ok: boolean;
  version: string;
  from: string | null;
  error?: string | null;
  mode?: string | null;
  /** Neustart-Schalter, die beim Einspielen gewünscht waren (z. B. ['--hidden']). */
  relaunchArgs?: string[];
}

export interface PendingUpdate {
  mode: UpdateMode;
  version: string;
  /** Geladene Datei: Setup, portable EXE oder Ordner-ZIP. */
  file: string;
  /** SHA-256 der EXE bzw. (Ordner) über den entpackten Ordner. */
  sha256: string;
  size: number;
  /** Nur Ordner-Version: entpackte neue Version und ihr Vorbereitungsordner. */
  newDir?: string;
  stagingDir?: string;
  files?: number;
  archiveSha256?: string;
}

export interface StartInstallOptions {
  /** Nach dem Einspielen neu starten (z. B. «Jetzt neu starten»). */
  relaunch?: boolean;
  /** Zusätzliche Schalter für den Neustart, z. B. ['--versteckt']. Installer: nur in der Status-Datei. */
  relaunchArgs?: string[];
  /** So lange auf die Quittung des Helfers warten (portabel 30 s, Ordner 60 s). */
  waitForHelperMs?: number;
}

export interface StartInstallResult {
  started: boolean;
  mode?: UpdateMode;
  error?: string;
}

/** Aufräum-Regel der App: Name mit Gruppe «version» (und optional «partial») oder Mindestalter. */
export interface CleanupRule {
  dir: string;
  match: RegExp;
  minAgeMs?: number;
}

export interface LoggerLike {
  warn?: (...args: unknown[]) => void;
  info?: (...args: unknown[]) => void;
}

export type LaunchFn = (file: string, args: string[]) => Promise<unknown>;

export interface UpdateCoreConfig {
  /** Kennung für Dateinamen und den Helfer-Schalter, z. B. 'zenit' → '--zenit-update-helfer='. */
  appId: string;
  currentVersion: string;
  /** Aus detectMode(); null/fehlend = keine automatischen Updates. */
  mode?: UpdateModeLabel | null;
  /** Aus detectMode(): installer: installierte EXE · portable: äussere EXE (PORTABLE_EXECUTABLE_FILE der eigenen Hülle) · ordner: Programmordner. */
  target?: string | null;
  /** Ordner-Version: Name der Programmdatei (Standard: Name der laufenden EXE). */
  exeName?: string;
  /** Ordner-Version: Einträge im Programmordner, die nie angefasst werden (z. B. ['Batzen-Daten']). */
  keep?: string[];
  /** Status-Datei im Datenordner der App (meist path.join(datenordner, STATUS_FILE)). */
  statusFile?: string | null;
  /** Standard: '--<appId>-update-helfer='. Pro App fest – nie ändern. */
  helperFlag?: string;
  /** Standard: os.tmpdir(). Dort liegen Auftrag, Quittung und Protokoll. */
  tempDir?: string;
  /** Standard: <tempDir>/<appId>-update.log */
  logFile?: string;
  /** Standard: <tempDir>/<appId>-update-staging (entpackte Ordner-Versionen). */
  stagingRoot?: string;
  /** Sicherung der alten Version behalten (Standard: true, versteckt, beim nächsten Update ersetzt). */
  keepBackup?: boolean;
  /** Regeln für cleanupDownloads() ohne Argument. */
  cleanupRules?: CleanupRule[];
  execPath?: string;
  pid?: number;
  ppid?: number;
  platform?: string;
  /** Ist die Setup-Datei noch gesperrt (läuft)? Standard: Windows, Datei nicht zum Schreiben zu öffnen (EBUSY). */
  isLocked?: (file: string) => boolean;
  launch?: LaunchFn;
  log?: LoggerLike;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => void;
}

export interface UpdateCore {
  readonly appId: string;
  readonly currentVersion: string;
  readonly mode: UpdateMode | null;
  readonly modeLabel: string | null;
  readonly target: string | null;
  readonly exeName: string | null;
  readonly keep: string[];
  /** Windows + bekannte Variante + Ziel vorhanden. */
  supported(): boolean;
  /** Geladenes und von der App geprüftes Update bereitlegen (prüft nochmals; Ordner: entpackt + Prüfsumme). */
  stage(update: { file: string; version: string; sha256?: string; size?: number }): Promise<PendingUpdate>;
  /** Nur Build-Server: lokale Datei als Update bereitlegen. */
  stageLocalFile(file: string, version?: string): Promise<PendingUpdate>;
  hasPending(): boolean;
  pending(): PendingUpdate | null;
  clearPending(): Promise<void>;
  /** Beim Beenden aufrufen (nach dem Speichern, nie beim Herunterfahren). */
  startInstall(options?: StartInstallOptions): Promise<StartInstallResult>;
  /**
   * Beim Start: Ergebnis des letzten Updates (einmal), sonst null. Läuft das Setup noch (siehe installInProgress),
   * ebenfalls null – die Status-Datei bleibt dann für die neue Version (ab Update 1.2.0).
   */
  evaluateLastUpdate(): UpdateResult | null;
  /**
   * Beim Start, vor dem ersten Fenster (ab Update 1.2.0): Installiert das beim letzten Beenden gestartete Setup noch?
   * Dann { version, from } – kurz «wird gerade aktualisiert» zeigen und die App beenden. Sonst null.
   */
  installInProgress(): { version: string; from: string | null } | null;
  /** Beim Start: alte und halbe Downloads, Auftragsreste, alte Skripte wegräumen. Gibt gelöschte Pfade zurück. */
  cleanupDownloads(rules?: CleanupRule[]): Promise<string[]>;
  paths(): { statusFile: string | null; logFile: string; tempDir: string; stagingRoot: string; helperFlag: string };
}

export declare function createUpdateCore(config: UpdateCoreConfig): UpdateCore;

export interface DetectedMode {
  /** null = keine automatischen Updates (Entwicklung, entpackter Ordner, portable Hülle ohne eigenen Entpack-Ordner, Store). */
  mode: UpdateMode | null;
  /**
   * kind 'portable' mit mode null: portable Hülle mit festem Entpack-Ordner (unpackDirName fehlt) – keine Updates.
   * kind 'store': Paket aus dem Microsoft Store (process.windowsStore) – Updates nur über den Store, nie eigene.
   */
  kind: 'portable' | 'installed' | 'ordner' | 'unpacked' | 'dev' | 'store';
  /** portable: die äussere EXE (PORTABLE_EXECUTABLE_FILE) · installer: die installierte EXE · ordner: Programmordner. */
  target: string | null;
  exeName: string | null;
  dir: string | null;
  /** PORTABLE_EXECUTABLE_FILE war gesetzt, stammt aber nicht von der eigenen Hülle (geerbt) und wurde nicht benutzt. */
  inherited?: boolean;
}

/**
 * «portabel» nur, wenn die App aus dem Entpack-Ordner ihrer eigenen portablen Hülle läuft (…\nsXXXX.tmp\app\,
 * unpackDirName: true). Ein geerbtes PORTABLE_EXECUTABLE_FILE (eine portable App hat diese App gestartet) zählt nie.
 */
export declare function detectMode(options: {
  isPackaged: boolean;
  /** Standard process.windowsStore (Electron: true im Store-Paket). */
  windowsStore?: boolean;
  execPath?: string;
  env?: Record<string, string | undefined>;
  /** Name des Deinstallers neben der EXE, z. B. 'Uninstall Zenit.exe'. */
  uninstaller?: string | null;
  /** Bietet die App eine Ordner-Version (ZIP) an? */
  ordner?: boolean;
  exists?: (file: string) => boolean;
  /** Standard: os.tmpdir() (dazu TEMP und TMP aus env) – erkennt den festen Entpack-Ordner %TEMP%\<Name>. */
  tempDir?: string;
}): DetectedMode;

export declare function normalizeMode(mode: unknown): UpdateMode | null;

/** Minimal das, was der Helfer-Modus von Electrons «app» braucht. */
export interface ElectronAppLike {
  setPath(name: string, path: string): void;
  disableHardwareAcceleration(): void;
  whenReady(): Promise<unknown>;
  exit(code?: number): void;
}

/**
 * Ganz am Anfang von main.js aufrufen (vor der Einzelinstanz-Sperre). true = dieser Prozess ist ein Update-Helfer:
 * die App darf dann nichts weiter tun. Er beendet sich selbst (Notbremse nach 10 min).
 */
export declare function runHelperModeIfRequested(
  app: ElectronAppLike,
  options: { appId?: string; helperFlag?: string; argv?: string[]; maxRuntimeMs?: number; tmpRoot?: string; run?: (jobFile: string, opts: { mustFinishBy: number }) => Promise<unknown> },
): boolean;

export interface SwapResult {
  ok: boolean;
  error?: string;
  late?: boolean;
}

export declare function runUpdateHelperProcess(
  jobFile: string,
  options?: {
    launch?: LaunchFn;
    swap?: (job: any, opts: { log: (m: string) => void; mustFinishBy: number | null }) => Promise<SwapResult>;
    swapOptions?: Record<string, unknown>;
    now?: () => number;
    pid?: number;
    logFile?: string;
    mustFinishBy?: number;
  },
): Promise<SwapResult>;

export interface SwapOptions {
  log?: (m: string) => void;
  isAlive?: (pid: number) => boolean;
  hide?: (file: string) => unknown;
  unblock?: (file: string) => unknown;
  rename?: (from: string, to: string) => Promise<void>;
  waitMs?: number;
  retryDelayMs?: number;
  settleMs?: number;
  now?: () => number;
  mustFinishBy?: number | null;
}

export declare function runPortableSwap(job: any, options?: SwapOptions): Promise<SwapResult>;
export declare function runFolderSwap(
  job: any,
  options?: SwapOptions & {
    copyTree?: (src: string, dest: string) => Promise<void>;
    hashTree?: (dir: string) => Promise<TreeHash>;
    statfs?: ((dir: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>) | null;
  },
): Promise<SwapResult>;

export declare function defaultHelperFlag(appId: string): string;
export declare function helperJobFromArgv(argv: readonly string[] | undefined, flag: string): string | null;
export declare function validateJob<T = any>(job: T): T;
export declare function validateRelaunchArgs(args: unknown): string[];

export declare function readStatus(file: string): UpdateStatus | null;
export declare function writeStatus(file: string | null | undefined, status: Partial<UpdateStatus> & Record<string, unknown>): boolean;
export declare function evaluateStatus(status: Partial<UpdateStatus> | null, currentVersion: string, now?: number, compare?: (a: string, b: string) => number): UpdateResult | null;
/** Läuft das beim Beenden gestartete Setup noch? (Zustand started, Installer-Art, Ziel nicht erreicht, ≤ 15 min, Setup gesperrt) */
export declare function installRunning(status: Partial<UpdateStatus> | null, currentVersion: string, now?: number, isLocked?: (file: string) => boolean, compare?: (a: string, b: string) => number): boolean;
/** Windows: true, wenn sich die EXE nicht zum Schreiben öffnen lässt (EBUSY, läuft); sonst false. */
export declare function exeLocked(file: string): boolean;

export declare function isNsisLaunchDir(dir: string): boolean;
export declare function isSafeCleanupDir(dir: string, tmpRoot?: string): boolean;

export declare function updateTestRequest(argv?: readonly string[], env?: Record<string, string | undefined>): { file: string; out: string } | null;
export interface UpdateTestOutput {
  v: 1;
  ok: boolean;
  appId: string;
  version: string;
  mode: UpdateMode | null;
  statusFile: string | null;
  logFile: string;
  tempDir: string;
  stagingRoot: string;
  helperFlag: string;
  staged?: { mode: UpdateMode; file: string; version: string };
  error?: string;
}
export declare function prepareUpdateTest(core: UpdateCore, request: { file: string; out: string }): Promise<UpdateTestOutput>;

export interface TreeHash {
  sha256: string;
  size: number;
  files: number;
  dirs: number;
}
export declare function extractZip(zipFile: string, destDir: string, options?: { maxEntries?: number; maxTotalBytes?: number; maxEntryBytes?: number }): Promise<{ files: number; dirs: number; bytes: number }>;
export declare function listZip(zipFile: string, options?: { maxEntries?: number; maxTotalBytes?: number; maxEntryBytes?: number }): Promise<Array<{ name: string; size: number; compSize: number; method: number }>>;
export declare function hashTree(dir: string): Promise<TreeHash>;
export declare function copyTree(src: string, dest: string): Promise<void>;

export declare function sha256File(file: string): Promise<string>;
export declare function waitForFile(file: string, timeoutMs: number, stepMs?: number): Promise<boolean>;
export declare function waitForExit(pid: number, timeoutMs?: number, isAlive?: (pid: number) => boolean, stepMs?: number): Promise<boolean>;
export declare function isRunning(pid: number): boolean;
/** Startet ein FENSTERprogramm losgelöst. Konsolenprogramme (powershell, cmd …) werden abgelehnt. */
export declare function launchDetached(file: string, args?: string[], options?: Record<string, unknown>): Promise<number>;
export declare function hideFile(file: string, options?: { platform?: string }): boolean;
export declare function removeZoneIdentifier(file: string, options?: { platform?: string }): Promise<boolean>;
export declare function compareVersions(a: string, b: string): number;
export declare function isValidVersion(v: unknown): v is string;
