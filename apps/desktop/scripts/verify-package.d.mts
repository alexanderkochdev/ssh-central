export function readPeImports(file: Buffer): { imports: string[]; delayImports: string[] } | null;
export function findMissingWindowsDlls(appDir: string): string[];
export function assertArgon2Runs(executable: string): void;
export default function verifyPackage(context: {
  appOutDir: string;
  electronPlatformName: string;
  packager: { appInfo: { productFilename: string }; executableName?: string };
}): void;
