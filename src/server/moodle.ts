import type { MoodleCourseSummary } from '../db/schema.ts';
import { classifyMoodleError, validatePublicMoodleUrl } from '../utils/memoryLogic.ts';

interface MoodleSiteInfo {
  sitename?: string;
  userid?: number;
  username?: string;
  fullname?: string;
  exception?: string;
  errorcode?: string;
  message?: string;
}

interface MoodleCourseRaw {
  id: number;
  shortname?: string;
  fullname?: string;
  summary?: string;
  visible?: number;
}

interface MoodleModuleRaw {
  id: number;
  name?: string;
  modname?: string;
  description?: string;
  contents?: Array<{
    type?: string;
    filename?: string;
    fileurl?: string;
    mimetype?: string;
    filesize?: number;
  }>;
}

interface MoodleSectionRaw {
  id: number;
  name?: string;
  summary?: string;
  modules?: MoodleModuleRaw[];
}

export class MoodleApiError extends Error {
  kind: ReturnType<typeof classifyMoodleError>;
  constructor(message: string, exceptionCode?: string) {
    super(message);
    this.kind = classifyMoodleError(message, exceptionCode);
  }
}

async function callMoodleWs<T>(
  instanceUrl: string,
  token: string,
  wsfunction: string,
  extraParams: Record<string, string> = {},
): Promise<T> {
  const url = validatePublicMoodleUrl(instanceUrl);
  const basePath = url.pathname.replace(/\/$/, '');
  const endpoint = new URL(`${url.origin}${basePath}/webservice/rest/server.php`);
  endpoint.searchParams.set('wstoken', token);
  endpoint.searchParams.set('wsfunction', wsfunction);
  endpoint.searchParams.set('moodlewsrestformat', 'json');
  for (const [k, v] of Object.entries(extraParams)) {
    endpoint.searchParams.set(k, v);
  }

  let response: Response;
  try {
    response = await fetch(endpoint.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(9000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to reach Moodle server.';
    throw new MoodleApiError(`Could not reach ${url.hostname}: ${msg}`);
  }

  if (!response.ok) {
    throw new MoodleApiError(`Moodle responded with HTTP ${response.status}. Verify Web Services are enabled.`);
  }

  const data = (await response.json()) as T & { exception?: string; errorcode?: string; message?: string };
  if (data && typeof data === 'object' && 'exception' in data && data.exception) {
    throw new MoodleApiError(data.message || 'Moodle rejected the request.', data.errorcode || data.exception);
  }
  return data;
}

export async function verifyMoodleConnection(instanceUrl: string, token: string): Promise<{
  siteName: string;
  userId: number | null;
  fullName: string;
}> {
  const info = await callMoodleWs<MoodleSiteInfo>(instanceUrl, token, 'core_webservice_get_site_info');
  return {
    siteName: info.sitename || 'Moodle Institution',
    userId: typeof info.userid === 'number' ? info.userid : null,
    fullName: info.fullname || info.username || 'Student',
  };
}

export async function fetchMoodleEnrolledCourses(
  instanceUrl: string,
  token: string,
  moodleUserId: number,
): Promise<MoodleCourseSummary[]> {
  const rawCourses = await callMoodleWs<MoodleCourseRaw[]>(
    instanceUrl,
    token,
    'core_enrol_get_users_courses',
    { userid: String(moodleUserId) },
  );
  if (!Array.isArray(rawCourses)) return [];
  return rawCourses
    .filter((c) => c && typeof c.id === 'number')
    .map((c) => ({
      id: c.id,
      shortName: (c.shortname || `COURSE-${c.id}`).trim(),
      fullName: (c.fullname || c.shortname || `Course ${c.id}`).trim(),
      summary: typeof c.summary === 'string' ? c.summary.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320) : '',
      selected: false,
    }));
}

export interface MoodleAccessibleResource {
  id: string;
  name: string;
  modname: string;
  sectionName: string;
  filename: string;
  mimeType: string;
  fileUrl: string | null;
  fileSizeBytes: number;
}

export async function fetchMoodleCourseResources(
  instanceUrl: string,
  token: string,
  courseId: number,
): Promise<MoodleAccessibleResource[]> {
  const sections = await callMoodleWs<MoodleSectionRaw[]>(
    instanceUrl,
    token,
    'core_course_get_contents',
    { courseid: String(courseId) },
  );
  if (!Array.isArray(sections)) return [];
  const resources: MoodleAccessibleResource[] = [];

  for (const sec of sections) {
    const secName = (sec.name || '').trim();
    for (const mod of sec.modules || []) {
      const contents = mod.contents || [];
      if (contents.length === 0) continue;
      for (const item of contents) {
        if (item.type !== 'file' || !item.filename) continue;
        resources.push({
          id: `${courseId}-${mod.id}-${item.filename}`,
          name: (mod.name || item.filename).trim(),
          modname: mod.modname || 'resource',
          sectionName: secName,
          filename: item.filename,
          mimeType: item.mimetype || 'application/octet-stream',
          fileUrl: item.fileurl || null,
          fileSizeBytes: item.filesize || 0,
        });
      }
    }
  }
  return resources;
}
