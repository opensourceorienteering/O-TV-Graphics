import { resolveDeskDeclaration } from '../../shared/deskDeclaration';
import { pickManifestFile } from './manifestFile';
/**
 * OGRAF Template Manager
 * Discovers, loads, and manages OGRAF templates
 */

import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import { OGrafManifest, OGrafTemplateInfo, TemplateSetInfo, GraphicZone, CUSTOM_TEMPLATE_SET, SYSTEM_TEMPLATE_SET } from '../../shared/types/ograf';
import { TemplateDataSourceConfig } from '../../shared/types/template-datasource';
import { validateAndCastManifest, ValidationError } from './OGrafValidator';
import { logger } from '../utils/logger';

/**
 * Template discovery result
 */
export interface TemplateDiscoveryResult {
  success: boolean;
  templatesFound: number;
  errors: TemplateError[];
}

/**
 * Template error
 */
export interface TemplateError {
  path: string;
  error: string;
  details?: ValidationError[];
}

/**
 * Template cache entry
 */
interface TemplateCacheEntry {
  manifestPath: string;
  manifest: OGrafManifest;
  templateInfo: OGrafTemplateInfo;
  lastModified: number;
}

/**
 * OGRAF Template Manager
 */
const LOGO_TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** A look's own logo (set.json "logo", a file in the look's folder) as a data URL, or undefined */
async function readLookLogo(setDir: string, file: unknown): Promise<string | undefined> {
  if (typeof file !== 'string' || !file) return undefined;
  const target = path.resolve(setDir, file);
  const type = LOGO_TYPES[path.extname(target).toLowerCase()];
  if (!type || !target.startsWith(path.resolve(setDir) + path.sep)) return undefined;
  try {
    const bytes = await fs.readFile(target);
    return bytes.length <= 512 * 1024 ? `data:${type};base64,${bytes.toString('base64')}` : undefined;
  } catch {
    return undefined;
  }
}

/** Folder (in the user templates folder) of graphics added to looks */
export const ADDITIONS = 'additions';
/** What a desk patch may set on a graphic: nothing that changes its code or identity */
export const DESK_PATCH_KEYS = ['v_olgrafik_kind', 'v_olgrafik_desk', 'v_olgrafik_fieldMap', 'v_olgrafik_zone'] as const;

export class OGrafManager {
  private templatesDir: string;
  /** Writable folder for imported looks and graphics (same layout as templatesDir) */
  private userDir?: string;
  private cache: Map<string, TemplateCacheEntry>;
  private sets: Map<string, TemplateSetInfo> = new Map();
  private setOfManifest: Map<string, string> = new Map();
  /** Root folder (templatesDir or userDir) each manifest was found in */
  private rootOfManifest: Map<string, string> = new Map();
  /** Folder of each set found by the last discovery */
  private setDirs: Map<string, string> = new Map();

  constructor(templatesDir: string, userDir?: string) {
    this.templatesDir = templatesDir;
    this.userDir = userDir;
    this.cache = new Map();
  }

  /**
   * Initialize the template manager
   * Must be called after construction
   */
  async initialize(): Promise<void> {
    // Verify templates directory exists (read-only check)
    // In production, templates are bundled in app.asar (read-only)
    // In development, templates are in the project directory
    // DO NOT attempt to create the directory - it should already exist

    // IMPORTANT: Use fsSync.existsSync() instead of fs.access()
    // Electron patches the sync fs methods to work with asar archives,
    // but the async fs.promises methods don't work with asar
    if (!fsSync.existsSync(this.templatesDir)) {
      // Templates directory doesn't exist - this is an error condition
      // Do NOT attempt to create it, especially not in app.asar (read-only)
      logger.error('Templates directory not found', {
        path: this.templatesDir,
        hint: 'Templates should be bundled with the app or in the project directory'
      });
      throw new Error(`Templates directory not found: ${this.templatesDir}`);
    }

    logger.debug('Templates directory verified', { path: this.templatesDir });

    if (this.userDir) {
      try {
        fsSync.mkdirSync(path.join(this.userDir, 'sets'), { recursive: true });
      } catch (error) {
        logger.warn('Could not create the imported templates folder', { path: this.userDir, error: (error as Error).message });
        this.userDir = undefined;
      }
    }
  }

  /**
   * Discover all OGRAF templates in the templates directory
   */
  async discoverTemplates(): Promise<TemplateDiscoveryResult> {
    logger.info('Discovering OGRAF templates', { dir: this.templatesDir });

    const errors: TemplateError[] = [];

    try {
      // Graphics live in template sets (templates/sets/<set>/<graphic>/); graphics directly in
      // templates/ form the "custom" set; templates/system/ holds tools that belong to no set.
      // Imported looks (userDir) are scanned first: an imported set replaces a built-in set
      // with the same id.
      const systemDir = path.join(this.templatesDir, SYSTEM_TEMPLATE_SET);
      this.sets.clear();
      this.setDirs.clear();
      this.setOfManifest.clear();
      this.rootOfManifest.clear();
      const candidates: Array<{ dir: string; name: string; setId: string; root: string }> = [];
      const roots = [
        ...(this.userDir && fsSync.existsSync(this.userDir) ? [{ dir: this.userDir, imported: true }] : []),
        { dir: this.templatesDir, imported: false }
      ];
      for (const root of roots) {
        const entries = await fs.readdir(root.dir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.name === 'sets' || entry.name === ADDITIONS || entry.name === SYSTEM_TEMPLATE_SET || entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
          candidates.push({ dir: path.join(root.dir, entry.name), name: entry.name, setId: CUSTOM_TEMPLATE_SET, root: root.dir });
        }
        const setsDir = path.join(root.dir, 'sets');
        if (!fsSync.existsSync(setsDir)) continue;
        for (const setEntry of await fs.readdir(setsDir, { withFileTypes: true })) {
          if (!setEntry.isDirectory() || setEntry.name.startsWith('_') || setEntry.name.startsWith('.')) continue;
          const existing = this.sets.get(setEntry.name);
          if (existing) {
            // An imported copy of this look is already loaded
            if (!root.imported) existing.replacesBuiltIn = true;
            continue;
          }
          const setDir = path.join(setsDir, setEntry.name);
          let meta: Partial<TemplateSetInfo> = {};
          try {
            meta = JSON.parse(await fs.readFile(path.join(setDir, 'set.json'), 'utf-8'));
          } catch {
            logger.warn('Template set without a readable set.json', { set: setEntry.name });
          }
          this.setDirs.set(setEntry.name, setDir);
          this.sets.set(setEntry.name, {
            id: setEntry.name,
            name: meta.name || setEntry.name,
            description: meta.description,
            author: meta.author,
            colors: meta.colors,
            fonts: meta.fonts,
            approvedEventsOnly: meta.approvedEventsOnly === true,
            hidden: meta.hidden === true,
            logoPreview: await readLookLogo(setDir, (meta as { logo?: unknown }).logo),
            templateCount: 0,
            source: root.imported ? 'imported' : 'built-in'
          });
          for (const g of await fs.readdir(setDir, { withFileTypes: true })) {
            if (!g.isDirectory() || g.name === 'fonts' || g.name.startsWith('_') || g.name.startsWith('.')) continue;
            candidates.push({ dir: path.join(setDir, g.name), name: g.name, setId: setEntry.name, root: root.dir });
          }
        }
      }
      // Graphics added to a look (Graphics library, import helper, .splitlook "extends" files):
      // <user>/additions/<lookId>/<graphic>/. A look this computer doesn't have: not in a look.
      const additionsDir = this.userDir ? path.join(this.userDir, ADDITIONS) : null;
      if (additionsDir && fsSync.existsSync(additionsDir)) {
        for (const look of await fs.readdir(additionsDir, { withFileTypes: true })) {
          if (!look.isDirectory() || look.name.startsWith('.') || look.name.startsWith('_')) continue;
          const setId = this.sets.has(look.name) ? look.name : CUSTOM_TEMPLATE_SET;
          for (const g of await fs.readdir(path.join(additionsDir, look.name), { withFileTypes: true })) {
            if (!g.isDirectory() || g.name.startsWith('.') || g.name.startsWith('_')) continue;
            candidates.push({ dir: path.join(additionsDir, look.name, g.name), name: g.name, setId, root: this.userDir! });
          }
        }
      }
      if (fsSync.existsSync(systemDir)) {
        for (const g of await fs.readdir(systemDir, { withFileTypes: true })) {
          if (g.isDirectory() && !g.name.startsWith('_')) candidates.push({ dir: path.join(systemDir, g.name), name: g.name, setId: SYSTEM_TEMPLATE_SET, root: this.templatesDir });
        }
      }

      // Find each folder's manifest in parallel (see pickManifestFile for the order)
      const templateDirs = await Promise.all(
        candidates.map(async ({ dir: templateDir, name, setId, root }) => {
          let names: string[];
          try {
            names = (await fs.readdir(templateDir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
          } catch {
            return null;
          }
          const pick = pickManifestFile(name, names);
          if (!pick) {
            logger.debug('Skipping directory without manifest', { dir: name });
            return null;
          }
          if ('ambiguous' in pick) {
            logger.warn('Skipping graphic folder with several manifests: keep one .ograf.json, or name it after the folder', { dir: templateDir, files: pick.ambiguous });
            return null;
          }
          if (pick.file === 'manifest.json') logger.debug('Found legacy manifest.json (should be renamed to .ograf.json)', { dir: name });
          const manifestPath = path.join(templateDir, pick.file);
          this.setOfManifest.set(manifestPath, setId);
          this.rootOfManifest.set(manifestPath, root);
          return manifestPath;
        })
      );

      // Filter out null values (directories without manifest)
      const validManifestPaths = templateDirs.filter((p): p is string => p !== null);

      // Load all templates in parallel using Promise.allSettled
      const results = await Promise.allSettled(
        validManifestPaths.map(manifestPath => this.loadTemplate(manifestPath))
      );

      // Process results
      let templatesFound = 0;
      results.forEach((result, index) => {
        const manifestPath = validManifestPaths[index];

        if (result.status === 'fulfilled') {
          const loadResult = result.value;

          if (loadResult.success) {
            templatesFound++;
            logger.info('Template loaded', {
              id: loadResult.manifest!.id,
              name: loadResult.manifest!.name
            });
          } else {
            errors.push({
              path: manifestPath,
              error: loadResult.error || 'Unknown error',
              details: loadResult.validationErrors
            });
          }
        } else {
          errors.push({
            path: manifestPath,
            error: result.reason?.message || 'Unknown error'
          });
        }
      });

      for (const entry of this.cache.values()) {
        const set = this.sets.get(entry.templateInfo.setId);
        if (set) set.templateCount++;
        if (set && entry.templateInfo.addition) set.additions = (set.additions ?? 0) + 1;
      }
      if ([...this.cache.values()].some(e => e.templateInfo.setId === CUSTOM_TEMPLATE_SET)) {
        this.sets.set(CUSTOM_TEMPLATE_SET, {
          id: CUSTOM_TEMPLATE_SET,
          name: 'Other graphics',
          description: 'Graphics placed directly in the templates folder, outside any set',
          templateCount: [...this.cache.values()].filter(e => e.templateInfo.setId === CUSTOM_TEMPLATE_SET).length
        });
      }

      logger.info('Template discovery complete', {
        found: templatesFound,
        errors: errors.length
      });

      return {
        success: true,
        templatesFound,
        errors
      };

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error('Template discovery failed', { error: errorMessage });

      return {
        success: false,
        templatesFound: 0,
        errors: [{
          path: this.templatesDir,
          error: errorMessage
        }]
      };
    }
  }

  /**
   * Load a single template from manifest path
   */
  async loadTemplate(manifestPath: string): Promise<{
    success: boolean;
    manifest?: OGrafManifest;
    error?: string;
    validationErrors?: ValidationError[];
  }> {
    try {
      // Read manifest file
      const manifestContent = await fs.readFile(manifestPath, 'utf-8');
      const manifestData = JSON.parse(manifestContent);

      // Validate manifest
      const validationResult = validateAndCastManifest(manifestData);

      if (!validationResult.valid) {
        logger.warn('Invalid OGRAF manifest', {
          path: manifestPath,
          errors: validationResult.errors
        });

        return {
          success: false,
          error: 'Manifest validation failed',
          validationErrors: validationResult.errors
        };
      }

      const manifest = validationResult.manifest;

      // Verify main file exists
      const templateDir = path.dirname(manifestPath);
      const mainFilePath = path.join(templateDir, manifest.main);

      try {
        await fs.access(mainFilePath);
      } catch {
        logger.warn('Main file not found', {
          manifest: manifestPath,
          mainFile: manifest.main
        });

        return {
          success: false,
          error: `Main file not found: ${manifest.main}`
        };
      }

      const existing = this.cache.get(manifest.id);
      if (existing && existing.manifestPath !== manifestPath) {
        return {
          success: false,
          error: `Duplicate graphic id "${manifest.id}" (already used by ${existing.manifestPath})`
        };
      }

      // Get file stats for caching
      const stats = await fs.stat(manifestPath);

      // Create template info (now async to load datasource config)
      const templateInfo = await this.createTemplateInfo(manifestPath, manifest);

      // Cache the template
      this.cache.set(manifest.id, {
        manifestPath,
        manifest,
        templateInfo,
        lastModified: stats.mtimeMs
      });

      return {
        success: true,
        manifest
      };

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error('Failed to load template', { path: manifestPath, error: errorMessage });
      
      return {
        success: false,
        error: errorMessage
      };
    }
  }

  /**
   * Load data source configuration for a template (if exists)
   */
  private async loadDataSourceConfig(templateDir: string, templateId: string): Promise<TemplateDataSourceConfig | null> {
    try {
      // Try to find datasource file: {template-id}.datasource.json
      const datasourcePath = path.join(templateDir, `${templateId}.datasource.json`);

      try {
        await fs.access(datasourcePath);
      } catch {
        // Datasource file doesn't exist - this is OK, not all templates need it
        return null;
      }

      // Read and parse datasource file
      const datasourceContent = await fs.readFile(datasourcePath, 'utf-8');
      const datasourceConfig = JSON.parse(datasourceContent) as TemplateDataSourceConfig;

      // Basic validation
      if (!datasourceConfig.version || !datasourceConfig.mode) {
        logger.warn('Invalid datasource config - missing required fields', { path: datasourcePath });
        return null;
      }

      logger.debug('Loaded datasource config', {
        templateId,
        mode: datasourceConfig.mode,
        hasApiControls: !!datasourceConfig.api?.uiControls,
        controlCount: datasourceConfig.api?.uiControls?.length || 0
      });
      return datasourceConfig;

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.warn('Failed to load datasource config', { templateId, error: errorMessage });
      return null;
    }
  }

  /**
   * Create template info for UI
   */
  private async createTemplateInfo(manifestPath: string, original: OGrafManifest): Promise<OGrafTemplateInfo> {
    const setOf = this.setOfManifest.get(manifestPath) ?? CUSTOM_TEMPLATE_SET;
    // The import helper's settings for a graphic in a look (desk.json beside the look)
    const manifest = { ...original, ...this.getDeskPatch(setOf, original.id) } as OGrafManifest;
    // Extract vendor-specific UI color if available
    const uicolor = (manifest as any).v_tvgrafik_uicolor ||
                    (manifest as any).v_spx_uicolor ||
                    0; // Default to gray

    // URL path below templates/ ("sets/iof/iof-results", or "my-graphic" outside sets)
    const templateDir = path.dirname(manifestPath);
    // Imported graphics are served from the same /templates/ URL as built-in ones
    const root = this.rootOfManifest.get(manifestPath) ?? this.templatesDir;
    const directoryName = path.relative(root, templateDir).split(path.sep).join('/');
    const setId = this.setOfManifest.get(manifestPath) ?? CUSTOM_TEMPLATE_SET;
    const zoneValue = (manifest as any).v_olgrafik_zone;
    const zone: GraphicZone | undefined = ['main', 'lower', 'side', 'corner', 'full'].includes(zoneValue) ? zoneValue : undefined;

    const resolved = resolveDeskDeclaration(manifest);
    // OGraf: supportsRealTime false means the graphic only renders offline (goToTime); Live can't play it
    const declaration = manifest.supportsRealTime === false
      ? { ...resolved, warnings: [...resolved.warnings, 'This graphic does not support real-time rendering (supportsRealTime is false), so it cannot be played live'] }
      : resolved;
    for (const warning of declaration.warnings) logger.warn(warning, { id: manifest.id });

    // Load datasource configuration (if exists)
    const dataSourceConfig = await this.loadDataSourceConfig(templateDir, manifest.id);

    return {
      type: 'ograf',
      desk: declaration.desk,
      deskWarnings: declaration.warnings,
      manifestPath,
      manifest,
      description: manifest.description || manifest.name,
      uicolor,
      webplayout: templateDir,
      directoryName, // URL path below templates/
      dataSourceConfig, // Add datasource config (null if not found)
      setId,
      zone,
      ...(root === this.userDir && directoryName.startsWith(`${ADDITIONS}/`) ? { addition: true as const } : {}),
      ...(this.getReplacements(setId)[manifest.id] ? { replaces: this.getReplacements(setId)[manifest.id] } : {})
    };
  }

  /**
   * Graphics used instead of others in a look: new graphic id -> replaced graphic id. From
   * <user>/additions/<look>/overrides.json and, for an imported look, <user>/sets/<look>/overrides.json.
   */
  /**
   * Desk settings the import helper saved for a graphic of a look whose files it can't change
   * (a built-in look's graphic, e.g. the Name strap): only the desk entry, field map and position
   */
  getDeskPatch(setId: string, graphicId: string): Partial<Pick<OGrafManifest, 'v_olgrafik_zone'>> & Record<string, unknown> {
    if (!this.userDir || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(String(setId))) return {};
    const out: Record<string, unknown> = {};
    for (const file of [path.join(this.userDir, ADDITIONS, setId, 'desk.json'), path.join(this.userDir, 'sets', setId, 'desk.json')]) {
      try {
        const patch = JSON.parse(fsSync.readFileSync(file, 'utf-8'))?.[graphicId];
        if (!patch || typeof patch !== 'object') continue;
        for (const key of DESK_PATCH_KEYS) if (patch[key] !== undefined) out[key] = patch[key];
      } catch {
        // no patches for this look
      }
    }
    return out;
  }

  getReplacements(setId: string): Record<string, string> {
    // A look id is one folder name; anything else would read outside the templates folder
    if (!this.userDir || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(String(setId))) return {};
    const out: Record<string, string> = {};
    for (const file of [path.join(this.userDir, ADDITIONS, setId, 'overrides.json'), path.join(this.userDir, 'sets', setId, 'overrides.json')]) {
      try {
        const replaces = JSON.parse(fsSync.readFileSync(file, 'utf-8'))?.replaces;
        if (replaces && typeof replaces === 'object') {
          for (const [k, v] of Object.entries(replaces)) if (typeof v === 'string') out[k] = v;
        }
      } catch {
        // no overrides for this look
      }
    }
    return out;
  }

  /**
   * Get all loaded templates
   */
  getAllTemplates(): OGrafTemplateInfo[] {
    return Array.from(this.cache.values()).map(entry => entry.templateInfo);
  }

  /** Template sets found by the last discovery, sorted by name ("Other graphics" last) */
  getTemplateSets(): TemplateSetInfo[] {
    return [...this.sets.values()].sort((a, b) =>
      (a.id === CUSTOM_TEMPLATE_SET ? 1 : 0) - (b.id === CUSTOM_TEMPLATE_SET ? 1 : 0) || a.name.localeCompare(b.name));
  }

  /**
   * Get template by ID
   */
  getTemplateById(id: string): OGrafTemplateInfo | null {
    const entry = this.cache.get(id);
    return entry ? entry.templateInfo : null;
  }

  /**
   * Get template manifest by ID
   */
  getManifestById(id: string): OGrafManifest | null {
    const entry = this.cache.get(id);
    return entry ? entry.manifest : null;
  }

  /**
   * Reload a specific template
   */
  async reloadTemplate(id: string): Promise<boolean> {
    const entry = this.cache.get(id);
    if (!entry) {
      logger.warn('Template not found for reload', { id });
      return false;
    }

    logger.info('Reloading template', { id });
    const result = await this.loadTemplate(entry.manifestPath);
    return result.success;
  }

  /**
   * Clear template cache
   */
  clearCache(): void {
    logger.info('Clearing template cache');
    this.cache.clear();
  }

  /**
   * Get cache statistics
   */
  getCacheStats(): {
    totalTemplates: number;
    templateIds: string[];
  } {
    return {
      totalTemplates: this.cache.size,
      templateIds: Array.from(this.cache.keys())
    };
  }

  /**
   * Check if template needs reload (file modified)
   */
  async needsReload(id: string): Promise<boolean> {
    const entry = this.cache.get(id);
    if (!entry) return false;

    try {
      const stats = await fs.stat(entry.manifestPath);
      return stats.mtimeMs > entry.lastModified;
    } catch {
      return false;
    }
  }

  /**
   * Get templates directory path
   */
  getTemplatesDirectory(): string {
    return this.templatesDir;
  }

  /** Writable folder for imported looks and graphics, if there is one */
  getUserDirectory(): string | undefined {
    return this.userDir;
  }

  /** Folder of a set found by the last discovery */
  getSetDirectory(setId: string): string | undefined {
    return this.setDirs.get(setId);
  }
}

/**
 * Singleton instance
 */
let managerInstance: OGrafManager | null = null;

/**
 * Initialize the template manager
 */
export async function initTemplateManager(templatesDir: string, userDir?: string): Promise<OGrafManager> {
  if (!managerInstance) {
    managerInstance = new OGrafManager(templatesDir, userDir);
    await managerInstance.initialize();
    logger.info('OGRAF Template Manager initialized', { templatesDir, userDir });
  }
  return managerInstance;
}

/** The template manager, or undefined before it is initialised */
export function findTemplateManager(): OGrafManager | undefined {
  return managerInstance ?? undefined;
}

/**
 * Get template manager instance
 */
export function getTemplateManager(): OGrafManager {
  if (!managerInstance) {
    throw new Error('Template manager not initialized. Call initTemplateManager() first.');
  }
  return managerInstance;
}

