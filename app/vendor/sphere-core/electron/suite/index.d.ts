// Typen für den Verbund der Sphere-Apps (electron/suite/index.cjs).
// TypeScript-Apps importieren den Ordner: import { createVerbund } from '<…>/vendor/sphere-core/electron/suite'

export declare const VERBUND_VERSION: string;

// ------------------------------------------------------------------------------------------------ Katalog
export type AppGruppe = 'office' | 'weitere';
export type LeisteRegel = 'immer' | 'installiert' | 'nie';

export interface KatalogEintrag {
  readonly id: string;
  readonly name: string;
  readonly beschreibung: string;
  readonly gruppe: AppGruppe;
  readonly leiste: LeisteRegel;
  /** Ziffer für Alt+1 … Alt+9 oder null */
  readonly taste: number | null;
  readonly farbe: string;
  /** Link-Schema (zenit, planwerk, folio, raster, feder, prisma, kontor) oder null */
  readonly schema: string | null;
  readonly technik: 'electron' | 'go' | 'rust' | 'dotnet';
  /** Programmname am Standard-Ort, z. B. «Zenit.exe» */
  readonly exe: string;
  readonly exeMuster: RegExp;
  /** Standard-Ordner unter %LOCALAPPDATA%\Programs bzw. %ProgramFiles% */
  readonly ordner: readonly string[];
  readonly anzeigename: readonly string[];
  readonly herausgeber: readonly string[];
  readonly download: string | null;
  /** Dateiendungen, die die App öffnet (z. B. ['.pdf']) */
  readonly dateien: readonly string[];
  readonly geplant: boolean;
  readonly adminrechte: boolean;
  /** Produkt-ID im Microsoft Store (9…, 12 Zeichen) oder null – nur aus der eingebauten Liste. */
  readonly store: string | null;
  /** Ausführungs-Alias der Store-Version: «sphere-<id>.exe» */
  readonly alias: string;
}

export declare const KATALOG: readonly KatalogEintrag[];
export declare function katalogEintrag(id: string): KatalogEintrag | null;
export declare function eintragFuerSchema(schema: string): KatalogEintrag | null;
export declare function katalogPruefen(liste?: readonly KatalogEintrag[]): true;

/** Version der eingebauten App-Liste (JJJJMMTTnn) */
export declare const KATALOG_VERSION: number;
/** Woher die geltende App-Liste kommt: zentrale (signierte) Liste oder eingebaute */
export declare const KATALOG_QUELLE: { readonly version: number; readonly zentral: boolean; readonly eingebaut: number };
/** Feste Adresse der zentralen App-Liste (GitHub) */
export declare const ZENTRAL_URL: string;
export interface KatalogInhalt {
  format: 'sphere-katalog';
  version: number;
  apps: object[];
}
/** Eingebaute Liste als Inhalt der zentralen Liste (Workflow «Katalog» in sphere-office) */
export declare function katalogExport(): KatalogInhalt;
/** Signierte zentrale Liste prüfen (wirft bei jedem Fehler) */
export declare function zentralePruefen(bytes: Uint8Array, o?: { schluessel?: string }): { version: number; liste: readonly KatalogEintrag[] };
/**
 * Zentrale Liste holen (über den Netzzugang der App: nur GitHub) und ablegen, wenn gültig und neuer. Gilt ab dem
 * nächsten Start. Wirft bei Netz- oder Prüffehlern.
 */
export declare function katalogAktualisieren(o: { holen: (url: string, o: { maxBytes: number }) => Promise<Uint8Array> }): Promise<{ neu: boolean; version: number }>;

// -------------------------------------------------------------------------------------------------- Links
export declare const LINK_VERSION: number;
export declare const MAX_LINK: number;

export interface FeldSchema {
  readonly typ: 'text' | 'mehrzeilig' | 'datum' | 'zeitpunkt' | 'ja' | 'emails' | 'verweis' | 'id' | 'app' | 'datei' | 'zahl';
  readonly pflicht: boolean;
  readonly max?: number;
  readonly min?: number;
  readonly endungen?: readonly string[];
}
export interface AktionsSchema {
  readonly beschreibung: string;
  /** Darf ohne Rückfrage ausgeführt werden (nur Anzeigen/Navigieren). */
  readonly harmlos: boolean;
  /** Auch von App-Versionen ohne Verbund-Anmeldung verstanden (Planwerk 1.x). */
  readonly altKompatibel: boolean;
  readonly felder: Readonly<Record<string, FeldSchema>>;
}
export declare const SCHEMA: Readonly<Record<string, Readonly<Record<string, AktionsSchema>>>>;
export declare const SCHEMATA: readonly string[];

/** Geprüfter Link («Absicht») – nur ein Vorschlag: die App fragt nach, ausser harmlos ist true. */
export interface Absicht {
  readonly app: string;
  readonly aktion: string;
  readonly version: number;
  readonly harmlos: boolean;
  readonly werte: Readonly<Record<string, string | number | boolean | readonly string[]>>;
  /** Angabe des Absenders (nicht geprüft) */
  readonly quelle: string | null;
}

export declare class LinkFehler extends Error {
  code: 'format' | 'zu-lang' | 'schema' | 'version' | 'aktion' | 'unbekannt' | 'feld' | 'pflicht';
}
export declare function linkLesen(roh: string, optionen?: { app?: string | null }): Absicht;
export declare function linkBauen(app: string, aktion: string, werte?: Record<string, unknown>): string;
export declare function absichtBeschreiben(absicht: Absicht): string;

export interface MailFelder {
  an?: string[] | string;
  cc?: string[] | string;
  bcc?: string[] | string;
  betreff?: string;
  text?: string;
}
export declare function mailtoBauen(felder?: MailFelder): string;
export declare function mailtoLesen(roh: string): {
  readonly an: string[];
  readonly cc: string[];
  readonly bcc: string[];
  readonly betreff: string;
  readonly text: string;
  readonly ignoriert: string[];
};
export declare function aktionenVon(app: string): string[];
export declare function emailGueltig(adresse: string): boolean;

// ------------------------------------------------------------------------- Befehlszeile / zweite Instanz
export declare function linkArgumente(argv: readonly string[], schemata: readonly string[]): string[];
export declare function absichtenAusArgv(argv: readonly string[], optionen: { app: string }): { absichten: Absicht[]; fehler: { code: string; meldung: string }[] };
export declare function dateienAusArgv(argv: readonly string[], optionen: { endungen: readonly string[]; plattform?: string; maxBytes?: number }): string[];
export declare class AbsichtenPuffer {
  constructor(optionen?: { max?: number; doppeltMs?: number; jetzt?: () => number });
  hinzufuegen(absicht: Absicht): boolean;
  nehmen(): Absicht[];
  readonly anzahl: number;
}
export interface ElectronAppLike {
  on(event: 'second-instance', listener: (event: unknown, argv: string[]) => void): unknown;
  removeListener(event: 'second-instance', listener: (event: unknown, argv: string[]) => void): unknown;
}
export declare function zweiteInstanzVerbinden(
  electronApp: ElectronAppLike,
  optionen: {
    app: string;
    zeigen?: () => void;
    beiAbsicht?: (absicht: Absicht) => void;
    beiDatei?: (pfad: string) => void;
    beiFehler?: (fehler: { code: string; meldung: string }) => void;
    endungen?: readonly string[] | null;
    argv?: readonly string[];
    plattform?: string;
  },
): () => void;

// ---------------------------------------------------------------------------------------------- Protokoll
export declare const PROTOKOLL_ARGUMENTE: readonly string[];
export declare function protokollBefehl(exe: string): string;
export interface ProtokollAppLike {
  isDefaultProtocolClient(protocol: string, path?: string, args?: string[]): boolean;
  setAsDefaultProtocolClient(protocol: string, path?: string, args?: string[]): boolean;
  removeAsDefaultProtocolClient(protocol: string, path?: string, args?: string[]): boolean;
  getApplicationInfoForProtocol(url: string): Promise<{ path: string; name: string }>;
}
export declare function protokollRegistrieren(o: {
  electronApp: ProtokollAppLike;
  app: string;
  exe: string;
  art: string | null;
  plattform?: string;
  existiert?: (p: string) => boolean;
}): Promise<{ registriert: boolean; grund: string }>;
export declare function protokollEntfernen(o: { electronApp: ProtokollAppLike; app: string; exe: string; plattform?: string }): boolean;

// ------------------------------------------------------------------------------ Verknüpfungen (sphere-link)
export declare const SLK_VERSION: number;
export declare class VerknuepfungsFehler extends Error {
  code: 'id' | 'schluessel' | 'format' | 'version' | 'code' | 'ziel';
}
export declare function neuerSchluessel(): Buffer;
export declare function versiegeln(schluessel: Buffer, von: string, an: string, inhalt: unknown): Buffer;
export declare function oeffnen(schluessel: Buffer, von: string, an: string, daten: Buffer): any;
export declare function codeErzeugen(ziel: string, schluessel: Buffer): string;
export declare function codeLesen(text: string, optionen?: { ziel?: string | null }): { readonly version: 1; readonly ziel: string; readonly schluessel: Buffer };
export declare function kanalDatei(ordner: string, von: string, an: string): string;
export declare function kanalSchreiben(o: { ordner?: string; von: string; an: string; schluessel: Buffer; inhalt: unknown }): string;
export declare function kanalLesen(o: { ordner?: string; von: string; an: string; schluessel: Buffer; maxBytes?: number }):
  | { ok: true; inhalt: any; geaendert: number }
  | { ok: false; grund: 'fehlt' | 'keine-datei' | 'zu-gross' | 'format' | 'version' | 'schluessel'; meldung: string };
export declare function kanalEntfernen(o: { ordner?: string; von: string; an: string }): boolean;

// ------------------------------------------------------------------------- Anmeldung, Erkennen, Starten
/** store: App aus dem Microsoft Store (exe = Ausführungs-Alias, Verbund 1.3) */
export type InstallArt = 'installer' | 'portable' | 'ordner' | 'store';
export declare const REGISTRIERUNG_FORMAT: number;
export interface Registrierung {
  readonly id: string;
  readonly exe: string;
  readonly art: InstallArt;
  readonly version: string | null;
  readonly links: number | null;
  readonly aktionen: readonly string[];
  readonly slk: readonly number[];
  readonly protokoll: string | null;
  readonly symbol: string | null;
}
export declare function registrierungPruefen(obj: unknown, optionen: { app: string; plattform?: string }): { ok: true; daten: Registrierung } | { ok: false; grund: string };
export declare function registrierungLesen(o: { ordner: string; app: string; plattform?: string }): { ok: true; daten: Registrierung } | { ok: false; grund: string };
export declare function registrierungSchreiben(o: {
  ordner: string;
  app: string;
  version: string;
  exe: string;
  art: string;
  aktionen?: readonly string[];
  symbol?: string | null;
  plattform?: string;
  existiert?: (p: string) => boolean;
  jetzt?: () => Date;
}): { geschrieben: boolean; grund: string };
export declare function registrierungEntfernen(o: { ordner: string; app: string; exe: string; plattform?: string }): boolean;

export interface DeinstallationsEintrag {
  readonly schluessel: string;
  readonly anzeigename: string;
  readonly version: string | null;
  readonly herausgeber: string | null;
  readonly ort: string | null;
  readonly symbol: string | null;
  readonly deinstallieren: string | null;
}
export declare function regDateiParsen(text: string): Map<string, Map<string, { typ: string; wert: unknown }>>;
export declare function deinstallationsEintraege(o?: {
  plattform?: string;
  env?: Record<string, string | undefined>;
  ausfuehren?: (datei: string, args: string[], optionen: object) => Promise<unknown>;
  tmp?: string;
  zeitlimitMs?: number;
}): Promise<DeinstallationsEintrag[]>;

export interface Fund {
  readonly id: string;
  readonly installiert: boolean;
  readonly exe: string | null;
  readonly version: string | null;
  readonly art: InstallArt | null;
  /** store: über den Ausführungs-Alias gefunden (Store-Version ohne eigene Registrierung) */
  readonly quelle: 'registrierung' | 'store' | 'deinstallation' | 'standardort' | null;
  /** liegt genau am Standard-Ort → ohne Rückfrage vertraut */
  readonly standardort: boolean;
  readonly registrierung: Registrierung | null;
  readonly hinweise: readonly string[];
}
export interface FindenOptionen {
  appsOrdner?: string;
  /** bisherige Orte der Registrierungen (Kern ≤ 1.2), nach appsOrdner gelesen */
  alteAppsOrdner?: string | string[];
  deinstallation?: () => Promise<DeinstallationsEintrag[]>;
  plattform?: string;
  env?: Record<string, string | undefined>;
  home?: string;
}
export declare function appFinden(id: string, optionen?: FindenOptionen): Promise<Fund>;
export declare function appsFinden(optionen?: FindenOptionen & { ids?: string[] | null }): Promise<Map<string, Fund>>;
export declare function kandidatPruefen(
  exe: string,
  eintrag: KatalogEintrag,
  optionen?: { plattform?: string; mitPe?: boolean; env?: Record<string, string | undefined>; home?: string },
): { ok: true; exe: string } | { ok: false; grund: string };

export declare function startUmgebung(env?: Record<string, string | undefined>): Record<string, string>;
export declare function istErhoeht(o?: { plattform?: string; env?: Record<string, string | undefined>; ausfuehren?: (datei: string, args: string[], optionen: object) => Promise<{ stdout: string }> }): Promise<boolean>;
export declare function programmStarten(exe: string, argumente?: string[], o?: { spawn?: (...args: any[]) => any; env?: Record<string, string | undefined>; plattform?: string }): Promise<number>;
export declare class Freigaben {
  constructor(o: { datei: string | null; plattform?: string; maxProApp?: number });
  hat(app: string, exe: string): boolean;
  merken(app: string, exe: string): void;
  vergessen(app?: string | null): void;
}

// -------------------------------------------------------------------------------------------------- Pfade
export type PfadErgebnis = { ok: true; pfad: string } | { ok: false; grund: string };
export declare function windowsPfadPruefen(p: string, o?: { endungen?: readonly string[] | null; ordner?: boolean; maxLaenge?: number }): PfadErgebnis;
export declare function lokalerPfadPruefen(p: string, o?: { plattform?: string; endungen?: readonly string[] | null; ordner?: boolean; maxLaenge?: number }): PfadErgebnis;
type OrtOptionen = { env?: Record<string, string | undefined>; plattform?: string; home?: string };
/** Gemeinsamer Ordner des Verbunds ab 1.3: %USERPROFILE%\.sphere-interactive (ausserhalb von AppData, siehe docs/store.md) */
export declare function verbundOrdner(o?: OrtOptionen): string;
export declare function appsOrdner(o?: OrtOptionen): string;
export declare function verknuepfungsOrdner(o?: OrtOptionen): string;
export declare function fensterOrdner(o?: OrtOptionen): string;
/** Orte bis Verbund 1.2 (%LOCALAPPDATA%\Sphere Interactive\…) – weiter gelesen */
export declare function alterAppsOrdner(o?: OrtOptionen): string;
export declare function alterVerknuepfungsOrdner(o?: OrtOptionen): string;
export declare function alterFensterOrdner(o?: OrtOptionen): string;
/** Eigene Daten ausserhalb von AppData (Verbund 1.4, docs/store.md «Daten») */
export declare const DATEN_FORMAT: 1;
export declare const DATEN_MARKE: string;
export declare class DatenFehler extends Error {
  code: 'NAME' | 'PFAD' | 'EINTRAG' | 'BELEGT' | 'VERKNUEPFUNG' | 'SPEZIAL' | 'GEAENDERT' | 'PRUEFUNG' | 'UNKLAR' | 'FEHLER';
}
/** %USERPROFILE%\.sphere-interactive\<Name> */
export declare function appDatenOrdner(name: string, o?: OrtOptionen): string;
export declare function datenUmziehen(o: {
  von: string;
  nach: string;
  eintraege: string[];
  /** Pfade innerhalb der Einträge, die nicht mitkommen (Zwischenspeicher), «/» als Trenner, z. B. «data/blobs». */
  auslassen?: string[];
  app?: string;
  plattform?: string;
  jetzt?: () => number;
}): Promise<{ status: 'bereit' | 'vorhanden' | 'neu' | 'umgezogen'; ordner: string; dateien?: number; bytes?: number }>;
/** Nie werfend: neu=false → am alten Ort weiterarbeiten und fehler anzeigen. */
export declare function datenOrdnerBereitstellen(o: {
  name: string;
  von: string;
  eintraege: string[];
  auslassen?: string[];
  o?: OrtOptionen;
  jetzt?: () => number;
}): Promise<{ ordner: string; status: 'bereit' | 'vorhanden' | 'neu' | 'umgezogen' | 'alt'; neu: boolean; dateien?: number; bytes?: number; fehler?: DatenFehler }>;
/** Synchron (gleiche Regeln) – für Apps, die den Datenordner schon beim Laden brauchen. */
export declare function datenUmziehenSync(o: Parameters<typeof datenUmziehen>[0]): Awaited<ReturnType<typeof datenUmziehen>>;
export declare function datenOrdnerBereitstellenSync(o: Parameters<typeof datenOrdnerBereitstellen>[0]): Awaited<ReturnType<typeof datenOrdnerBereitstellen>>;
/** Läuft die App als Paket aus dem Microsoft Store? (process.windowsStore) */
export declare function istStorePaket(o?: { windowsStore?: boolean }): boolean;
/** «sphere-<id>.exe» */
export declare function aliasName(id: string): string;
/** %LOCALAPPDATA%\Microsoft\WindowsApps\sphere-<id>.exe */
export declare function aliasPfad(id: string, o?: OrtOptionen): string;
/** Ausführungs-Alias einer Store-App prüfen (genauer Ort, Verweis in ein Store-Paket auf das Programm der App). */
export declare function aliasPruefen(exe: string, eintrag: KatalogEintrag, o?: OrtOptionen): { ok: true; exe: string; ziel: string } | { ok: false; grund: string };
/** ms-windows-store://pdp/?ProductId=<id> */
export declare function storeSeite(id: string): string;
/** Store-Seite eines Katalog-Eintrags (gültige Produkt-ID) oder null – «Installieren» öffnet sie zuerst. */
export declare function storeZiel(e: KatalogEintrag | null): string | null;
export declare const STORE_ID_RE: RegExp;

// ------------------------------------------------------------------- Liste «im Store live», Wechsel GitHub → Store
/** Geltende Liste (abgelegt und neuer, sonst eingebaut): IDs der Apps, deren Store-Seite öffentlich ist. */
export declare const STORE_LIVE: { readonly version: number; readonly zentral: boolean; readonly ids: ReadonlySet<string> };
export declare const STORE_LIVE_VERSION: number;
export declare const STORE_LIVE_URL: string;
export declare function istStoreLive(id: string): boolean;
export declare function storeLiveExport(): { format: 'sphere-store-live'; version: number; apps: Array<{ id: string; store: string }> };
export declare function storeLivePruefen(bytes: Uint8Array, o?: { schluessel?: string; katalog?: readonly KatalogEintrag[] }): { version: number; ids: Set<string> };
/** Bei der Update-Prüfung holen (wie katalogAktualisieren); gilt ab dem nächsten Start. Wirft bei Fehlern. */
export declare function storeLiveAktualisieren(o: { holen: (url: string, o: { maxBytes: number }) => Promise<Uint8Array> }): Promise<{ neu: boolean; version: number }>;
export type StoreWechselArt = 'aus' | 'anbieten' | 'installiert';
export interface StoreWechselZustand {
  readonly art: StoreWechselArt;
  readonly grund: string | null;
  readonly variante: string | null;
  readonly storeId: string | null;
  /** «Später» abgelaufen – beimStart() fragt */
  readonly faellig: boolean;
}
export interface StoreWechsel {
  zustand(): StoreWechselZustand;
  /** Von Hand (Info): fragt sofort */
  anbieten(): Promise<{ ok: boolean; schritt: string; grund?: string }>;
  /** Beim normalen Start (nie im Selbsttest): fragt, wenn fällig */
  beimStart(): Promise<{ ok: boolean; schritt: string }>;
  /** In der Beenden-Routine VOR einem Update: startet den Deinstaller, wenn «Jetzt wechseln» bestätigt wurde */
  beimBeenden(): Promise<{ gestartet: boolean; fehler?: string }>;
  /** Steht das Deinstallieren an? (dann kein Update installieren, nicht neu starten) */
  entferntBeimBeenden(): boolean;
  stoppen(): void;
}
export declare function createStoreWechsel(o: {
  id: string;
  installation: { art: string | null; exe: string | null };
  /** Deinstaller neben der EXE, z. B. «Uninstall Folio.exe» */
  uninstaller?: string;
  datenOrdner?: string;
  dialog: (opts: Record<string, unknown>) => Promise<{ response: number }>;
  oeffnen: (url: string) => Promise<void>;
  ordnerZeigen?: (datei: string) => void;
  beenden: () => void;
  log?: (m: string) => void;
}): StoreWechsel;
export declare const STORE_WECHSEL_DATEI: string;

// ------------------------------------------------------------------------------------- Wechsel im gleichen Fenster
export declare const FENSTER_VERSION: 1;
export type FensterZustand = 'normal' | 'maximiert' | 'vollbild';
export interface Uebergabe {
  readonly nonce: string;
  readonly von: string;
  readonly bounds: Readonly<Rechteck>;
  readonly zustand: FensterZustand;
}
export declare function uebergabeBauen(o: { nonce: string; von: string; bounds: Rechteck; zustand?: FensterZustand }): string;
export declare function uebergabePruefen(s: string): Uebergabe | null;
export declare function uebergabeAusArgv(argv: readonly string[]): Uebergabe | null;
export declare function lageSichtbar(bounds: Rechteck, displays: { workArea?: Rechteck; bounds?: Rechteck }[]): boolean;
export declare function installationsWurzeln(o?: { env?: Record<string, string | undefined>; plattform?: string; home?: string }): string[];
export declare function standardOrte(eintrag: KatalogEintrag, o?: { env?: Record<string, string | undefined>; plattform?: string; home?: string }): string[];
export declare function istStandardOrt(exe: string, eintrag: KatalogEintrag, o?: { env?: Record<string, string | undefined>; plattform?: string; home?: string }): boolean;
export declare function istWindowsProgramm(datei: string, o?: { minBytes?: number; maxBytes?: number }): { ok: true; groesse: number } | { ok: false; grund: string };

// ------------------------------------------------------------------------------------- Verbund einer App
export type LeistenZustand = 'aktuell' | 'bereit' | 'bestaetigen' | 'fehlt';
export interface LeistenEintrag {
  readonly id: string;
  readonly name: string;
  readonly beschreibung: string;
  readonly gruppe: AppGruppe;
  readonly taste: number | null;
  readonly farbe: string;
  readonly zustand: LeistenZustand;
  readonly version: string | null;
  readonly installierbar: boolean;
}
export type Ergebnis =
  | {
      readonly ok: true;
      readonly pid?: number;
      readonly aktuell?: boolean;
      readonly doppelt?: boolean;
      readonly url?: string;
      readonly ueber?: 'sphere-office' | 'store';
      /** Wechsel im gleichen Fenster begonnen (das eigene Fenster versteckt sich nach der Quittung der Ziel-App). */
      readonly gleichesFenster?: boolean;
    }
  | {
      readonly ok: false;
      readonly grund: 'ungueltig' | 'adminrechte' | 'eigene-app' | 'rechte-unbekannt' | 'erhoeht' | 'nicht-installiert' | 'abgelehnt' | 'fehler' | 'kein-download' | 'zu-alt';
      readonly meldung: string;
      readonly download?: string | null;
    };

export interface VerbundOptionen {
  app: string;
  version?: string | null;
  exe?: string | null;
  art?: InstallArt | null;
  datenOrdner?: string | null;
  aktionen?: string[];
  bestaetigen?: (info: { app: string; name: string; exe: string; version: string | null; art: string | null }) => Promise<boolean> | boolean;
  oeffneExtern?: (url: string) => Promise<unknown> | unknown;
  log?: (meldung: string, detail?: unknown) => void;
  plattform?: string;
  env?: Record<string, string | undefined>;
  home?: string;
  appsOrdner?: string;
  /** bisherige Orte (Standard %LOCALAPPDATA%\Sphere Interactive\Apps): gelesen und ausser im Store-Paket mitgeschrieben */
  alteAppsOrdner?: string | string[];
  deinstallation?: () => Promise<DeinstallationsEintrag[]>;
  istErhoeht?: () => Promise<boolean>;
  spawn?: (...args: any[]) => any;
  jetzt?: () => number;
  /** Wechsel im gleichen Fenster (Verbund 1.1): Hauptfenster der App. */
  fenster?: () => FensterLike | null;
  /** true, wenn diese Version fensterUebernehmen() beim Start und in «second-instance» aufruft. */
  fensterwechsel?: boolean;
  /** electron.screen – Lage einer Übergabe prüfen (ohne: eigene Lage bleibt). */
  bildschirm?: { getAllDisplays(): { workArea: Rechteck; bounds?: Rechteck }[] } | null;
  /** Vorderes Fenster geschlossen: wie «X» in dieser App (Standard fenster.close()). */
  gruppeGeschlossen?: (fenster: FensterLike) => void;
  fensterOrdner?: string;
  alteFensterOrdner?: string | string[];
  prozessLebt?: (pid: number) => boolean;
  warteMs?: number;
  intervallMs?: number;
}

export interface Rechteck {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Die benutzten Teile eines BrowserWindow. */
export interface FensterLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  getNormalBounds(): Rechteck;
  getBounds(): Rechteck;
  setBounds(r: Rechteck): void;
  maximize(): void;
  unmaximize(): void;
  setFullScreen(an: boolean): void;
  restore(): void;
  show(): void;
  hide(): void;
  focus(): void;
  close(): void;
  on(ereignis: string, fn: (...args: any[]) => void): unknown;
  once(ereignis: string, fn: (...args: any[]) => void): unknown;
  removeListener(ereignis: string, fn: (...args: any[]) => void): unknown;
}

export interface IpcMainLike {
  handle(kanal: string, fn: (event: any, ...args: any[]) => unknown): void;
  removeHandler(kanal: string): void;
}

export interface Verbund {
  readonly app: string;
  readonly appsOrdner: string;
  readonly alteAppsOrdner: readonly string[];
  /** diese App läuft als Store-Paket (art 'store') */
  readonly imStore: boolean;
  readonly freigaben: Freigaben;
  finden(id: string): Promise<Fund>;
  alleFinden(o?: { neu?: boolean }): Promise<Map<string, Fund>>;
  liste(o?: { neu?: boolean }): Promise<LeistenEintrag[]>;
  /** eigenesFenster: true = eigenes Fenster (Umschalt+Klick), sonst Wechsel im gleichen Fenster, wenn beide Apps es können. */
  starten(id: string, o?: { eigenesFenster?: boolean }): Promise<Ergebnis>;
  installieren(id: string): Promise<Ergebnis>;
  senden(ziel: string, aktion: string, werte?: Record<string, unknown>): Promise<Ergebnis>;
  mailVerfassen(felder?: MailFelder): Promise<Ergebnis>;
  oeffnenMit(ziel: string, datei: string): Promise<Ergebnis>;
  anmelden(o?: { symbol?: string | null }): { geschrieben: boolean; grund: string };
  protokoll(electronApp: ProtokollAppLike): Promise<{ registriert: boolean; grund: string }>;
  absichten(argv: readonly string[]): { absichten: Absicht[]; fehler: { code: string; meldung: string }[] };
  dateien(argv: readonly string[]): string[];
  /**
   * Übergabe aus der Befehlszeile übernehmen (Wechsel im gleichen Fenster): erster Start mit zeigen: false direkt nach
   * dem Erstellen des Fensters, «second-instance» mit zeigen: true. true, wenn eine gültige Übergabe da war.
   */
  fensterUebernehmen(argv: readonly string[], o?: { zeigen?: boolean }): boolean;
  fensterZustand(): { readonly aktiv: boolean; readonly verdeckt: string | null; readonly deckt: string | null };
  ipc(o?: { senden?: boolean }): Record<string, (...args: any[]) => unknown>;
  ipcEinrichten(ipcMain: IpcMainLike, o?: { erlaubt?: ((event: any) => boolean) | null; senden?: boolean }): () => void;
}

export declare const KANAELE: Readonly<{ liste: string; starten: string; installieren: string; senden: string }>;
export declare const FREIGABEN_DATEI: string;
export declare function createVerbund(o: VerbundOptionen): Verbund;
/** Ergebnis von detectMode() des Update-Kerns (nur die benutzten Felder). */
export interface ErkannteArt {
  mode: InstallArt | null;
  /** 'store': Paket aus dem Microsoft Store → art 'store' (exe setzt createVerbund: Ausführungs-Alias) */
  kind?: string;
  target: string | null;
  dir?: string | null;
  exeName?: string;
}
/** Art/EXE für den Verbund; «portable» nur aus der echten Hülle (geerbtes PORTABLE_EXECUTABLE_FILE wird erkannt). */
export declare function eigeneInstallation(
  d: ErkannteArt | null,
  o?: { execPath?: string; uninstaller?: string | null; plattform?: string; existiert?: (p: string) => boolean },
): { readonly art: InstallArt | null; readonly exe: string | null; readonly grund: string | null };
export declare function electronBestaetigung(o: {
  dialog: { showMessageBox(...args: any[]): Promise<{ response: number }> };
  fenster?: () => unknown;
}): (info: { name: string; exe: string; version: string | null; art: string | null }) => Promise<boolean>;
