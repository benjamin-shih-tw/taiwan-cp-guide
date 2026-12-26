(() => {
  "use strict";

  const APP_ASSET_BASE = new URL(".", document.currentScript?.src || location.href);

  const STORAGE = {
    read: "taiwan_cp_read_topics",
    theme: "taiwan_cp_theme_v2",
    last: "taiwan_cp_last_topic_v2"
  };

  function readStorage(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }

  function writeStorage(key, value) {
    try { localStorage.setItem(key, value); } catch (_) {}
  }

  const state = {
    read: safeArray(readStorage(STORAGE.read)),
    theme: readStorage(STORAGE.theme) || "system",
    roadmapFilter: "all",
    courseSearch: "",
    courseDomain: "all",
    courseLevel: "all",
    activeTopic: null,
    baseView: "home",
    problemDomain: "",
    problemLadder: ""
  };

  let TEMPLATES = Array.isArray(window.TEMPLATE_DATA) ? window.TEMPLATE_DATA : [];
  let templatesPromise = null;
  let unit00Promise = null;

  const NOTION_COURSES = Array.isArray(window.NOTION_COURSES) ? window.NOTION_COURSES : [];
  const NOTION_LADDERS = Array.isArray(window.NOTION_LADDERS) ? window.NOTION_LADDERS : [];
  const NOTION_CHILD_PAGES = window.NOTION_CHILD_PAGES || {};
  const NOTION_FALLBACK_FILES = window.NOTION_FALLBACK_FILES || {};
  const NOTION_DOMAIN_ORDER = Array.isArray(window.NOTION_DOMAIN_ORDER) ? window.NOTION_DOMAIN_ORDER : [];
  const NOTION_DOMAIN_RELATIONS = window.NOTION_DOMAIN_RELATIONS || {};
  NOTION_COURSES.forEach(course => {
    course.domains = Array.isArray(NOTION_DOMAIN_RELATIONS[course.id])
      ? NOTION_DOMAIN_RELATIONS[course.id].slice()
      : [];
    course.domain = course.domains[0] || "";
    const localContent = String(course.content || "").trim();
    if (typeof course.hasContent !== "boolean") {
      course.hasContent = localContent ? true : null;
    }
    // "Coming soon" in details is presentation metadata only. Content may have
    // been added later in Notion, so never suppress a live page based on it.
    course.isPlaceholder = course.hasContent === false;
  });
  const notionCourseMap = new Map(NOTION_COURSES.map(course => [course.id, course]));

  const LIVE_API_BASE = (location.hostname.endsWith(".github.io") ? "https://taiwan-cp-guide.vercel.app" : location.origin) + "/api/coding-course";
  const PAGE_CACHE_TTL = 90_000;
  const PAGE_CACHE_LIMIT = 24;
  const STATIC_COURSE_FALLBACK = new Map(NOTION_COURSES.map(course => [course.id, { ...course }]));
  const STATIC_LADDER_FALLBACK = new Map(NOTION_LADDERS.map(ladder => [ladder.id, { ...ladder }]));
  const CATALOG_REFRESH_TTL = 30_000;
  const courseSearchIndex = new WeakMap();
  const pagePayloadCache = new Map();
  const pagePayloadPromises = new Map();
  const legacyFallbackCache = new Map();
  const activePageRenders = new Map();
  const renderedViews = new Set();
  let notionRendererPromise = null;
  let liveCatalogSignature = "";
  let lastCatalogRefresh = 0;
  window.CODING_COURSE_IDS = NOTION_COURSES.map(course => course.id);

  function rebuildCourseMap() {
    notionCourseMap.clear();
    NOTION_COURSES.forEach(course => notionCourseMap.set(course.id, course));
    window.CODING_COURSE_IDS = NOTION_COURSES.map(course => course.id);
  }

  function courseSearchText(course) {
    if (courseSearchIndex.has(course)) return courseSearchIndex.get(course);
    const text = ((course.title || "") + " " + (course.details || "") + " " +
      (course.domains || []).join(" ") + " " + (course.content || "")).toLowerCase();
    courseSearchIndex.set(course, text);
    return text;
  }

  function ensureTemplates() {
    if (TEMPLATES.length) return Promise.resolve(TEMPLATES);
    if (templatesPromise) return templatesPromise;

    templatesPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-template-data]');
      const node = existing || document.createElement("script");
      node.src = new URL("../data/templates.js", APP_ASSET_BASE).href;
      node.async = true;
      node.dataset.templateData = "1";
      node.addEventListener("load", () => {
        TEMPLATES = Array.isArray(window.TEMPLATE_DATA) ? window.TEMPLATE_DATA : [];
        resolve(TEMPLATES);
      }, { once: true });
      node.addEventListener("error", reject, { once: true });
      if (!existing) document.head.appendChild(node);
    }).catch(error => {
      templatesPromise = null;
      throw error;
    });

    return templatesPromise;
  }

  function ensureUnit00Snapshot() {
    if (unit00Promise) return unit00Promise;
    unit00Promise = new Promise((resolve, reject) => {
      const node = document.createElement("script");
      node.src = new URL("../data/notion_unit00_snapshot.js", APP_ASSET_BASE).href;
      node.async = true;
      node.addEventListener("load", () => {
        if (!liveCatalogSignature) {
          const snapshot = (window.NOTION_LADDERS || []).filter(item => item.domain === "00 Fundamentals");
          NOTION_LADDERS.splice(0, NOTION_LADDERS.length,
            ...NOTION_LADDERS.filter(item => item.domain !== "00 Fundamentals"), ...snapshot);
        }
        resolve();
      }, { once: true });
      node.addEventListener("error", reject, { once: true });
      document.head.appendChild(node);
    }).catch(error => {
      console.warn("[Coding Course] problem snapshot unavailable", error);
    });
    return unit00Promise;
  }

  let compLaddersPromise = null;
  function ensureCompetitionLadders() {
    if (window.COMPETITION_LADDERS && window.COMPETITION_LADDERS.length) {
      return Promise.resolve();
    }
    if (compLaddersPromise) return compLaddersPromise;
    compLaddersPromise = new Promise((resolve) => {
      const node = document.createElement("script");
      node.src = new URL("../data/competition_ladders.js", APP_ASSET_BASE).href;
      node.async = true;
      node.addEventListener("load", () => resolve(), { once: true });
      node.addEventListener("error", () => resolve(), { once: true });
      document.head.appendChild(node);
    });
    return compLaddersPromise;
  }

  function getAllProblemLadders() {
    const list = [...NOTION_LADDERS];
    if (Array.isArray(window.COMPETITION_LADDERS)) {
      const existingIds = new Set(list.map(l => l.id));
      for (const item of window.COMPETITION_LADDERS) {
        if (!existingIds.has(item.id)) list.push(item);
      }
    }
    return list;
  }

  function ensureNotionRenderer() {
    if (window.NotionXBridge?.render) return Promise.resolve();
    if (notionRendererPromise) return notionRendererPromise;

    const stylesheet = new Promise((resolve, reject) => {
      const existing = document.querySelector('link[data-notion-renderer]');
      if (existing?.dataset.loaded === "1") return resolve();
      const link = existing || document.createElement("link");
      link.rel = "stylesheet";
      link.href = new URL("notion-renderer.css", APP_ASSET_BASE).href;
      link.dataset.notionRenderer = "1";
      link.addEventListener("load", () => {
        link.dataset.loaded = "1";
        resolve();
      }, { once: true });
      link.addEventListener("error", reject, { once: true });
      if (!existing) document.head.appendChild(link);
    });

    const script = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-notion-renderer]');
      if (window.NotionXBridge?.render) return resolve();
      const node = existing || document.createElement("script");
      node.src = new URL("notion-renderer.js?v=51", APP_ASSET_BASE).href;
      node.async = true;
      node.dataset.notionRenderer = "1";
      node.addEventListener("load", () => window.NotionXBridge?.render
        ? resolve()
        : reject(new Error("Notion renderer unavailable")), { once: true });
      node.addEventListener("error", reject, { once: true });
      if (!existing) document.head.appendChild(node);
    });

    notionRendererPromise = Promise.all([stylesheet, script]).catch(error => {
      notionRendererPromise = null;
      document.querySelectorAll('[data-notion-renderer]').forEach(node => node.remove());
      throw error;
    });
    return notionRendererPromise;
  }

  function rememberPagePayload(pageId, payload) {
    pagePayloadCache.delete(pageId);
    pagePayloadCache.set(pageId, { payload, savedAt: Date.now() });
    while (pagePayloadCache.size > PAGE_CACHE_LIMIT) {
      pagePayloadCache.delete(pagePayloadCache.keys().next().value);
    }
    return payload;
  }

  async function fetchNotionPayload(pageId, fresh = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 40_000);
    try {
      const response = await fetch(LIVE_API_BASE + "/page/" + encodeURIComponent(pageId) +
        (fresh ? "?fresh=" + Date.now() : ""), {
        cache: fresh ? "no-store" : "default",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("Notion API " + response.status);

      const payload = await response.json();
      const payloadId = String(payload.id || "").replace(/-/g, "").toLowerCase();
      if (payloadId !== pageId || (!payload.blockMap?.block && typeof payload.markdown !== 'string')) {
        throw new Error("Notion API returned a mismatched page");
      }
      return rememberPagePayload(pageId, payload);
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadNotionPayload(pageId, fresh = false) {
    if (fresh) return fetchNotionPayload(pageId, true);
    const cached = pagePayloadCache.get(pageId);
    if (cached && Date.now() - cached.savedAt < PAGE_CACHE_TTL) return cached.payload;

    // A hover/touch prefetch and the subsequent open share the same request.
    // We intentionally let the shared request finish even if one overlay closes,
    // because the result becomes useful cache for the next lesson open.
    if (pagePayloadPromises.has(pageId)) return pagePayloadPromises.get(pageId);

    const promise = fetchNotionPayload(pageId);
    pagePayloadPromises.set(pageId, promise);
    const clearPending = () => {
      if (pagePayloadPromises.get(pageId) === promise) pagePayloadPromises.delete(pageId);
    };
    promise.then(clearPending, clearPending);
    return promise;
  }

  function compactNotionId(value) {
    return String(value || "").replace(/-/g, "").toLowerCase();
  }

  function notionRecordBlock(blockMap, id) {
    const cleanId = compactNotionId(id);
    if (!cleanId) return null;
    const blocks = blockMap?.block || {};
    const dashedId = cleanId.replace(
      /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/i,
      "$1-$2-$3-$4-$5"
    );
    const entry = blocks[cleanId] || blocks[dashedId] ||
      Object.values(blocks).find(item =>
        compactNotionId(item?.value?.id) === cleanId
      );
    return entry?.value || null;
  }

  function isNotionPageBlock(block) {
    return ["page", "child_page", "collection_view_page"].includes(
      String(block?.type || "").toLowerCase()
    );
  }

  function findNotionPageAncestor(blockMap, targetId) {
    const cleanId = compactNotionId(targetId);
    const targetBlock = notionRecordBlock(blockMap, cleanId);
    if (!targetBlock) return null;

    // A real page link should open that page. Only non-page blocks need their
    // containing page resolved so the renderer can scroll to the block.
    if (isNotionPageBlock(targetBlock)) {
      return { pageId: cleanId, blockId: "" };
    }

    const visited = new Set([cleanId]);
    let current = targetBlock;

    while (current?.parent_id) {
      const parentId = compactNotionId(current.parent_id);
      if (!parentId || visited.has(parentId)) break;
      visited.add(parentId);

      const parent = notionRecordBlock(blockMap, parentId);
      if (!parent) break;
      if (isNotionPageBlock(parent)) {
        return { pageId: parentId, blockId: cleanId };
      }
      current = parent;
    }

    return null;
  }

  async function loadNotionTargetPayload(targetId, fresh = false) {
    const cleanId = compactNotionId(targetId);
    const targetPayload = await loadNotionPayload(cleanId, fresh);
    if (typeof targetPayload.markdown === 'string') return targetPayload;
    const resolved = findNotionPageAncestor(targetPayload.blockMap, cleanId);

    if (!resolved?.blockId || !resolved.pageId || resolved.pageId === cleanId) {
      return targetPayload;
    }

    try {
      const pagePayload = await loadNotionPayload(resolved.pageId, fresh);
      if (!pagePayload?.blockMap?.block) return targetPayload;

      let blockMap = pagePayload.blockMap;
      if (!notionRecordBlock(blockMap, cleanId)) {
        // Keep the full page as the renderer root, but retain the clicked block
        // if the page response omitted it from its initially materialized map.
        blockMap = {
          ...blockMap,
          block: {
            ...(targetPayload.blockMap?.block || {}),
            ...(blockMap.block || {})
          }
        };
      }

      return {
        ...pagePayload,
        id: cleanId,
        blockId: resolved.blockId,
        resolvedPageId: resolved.pageId,
        blockMap
      };
    } catch (error) {
      console.warn("[Coding Course] containing Notion page unavailable", resolved.pageId, error);
      return targetPayload;
    }
  }

  function warmLesson(pageId) {
    const cleanId = String(pageId || "").replace(/-/g, "").toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(cleanId)) return;

    const known = notionCourseMap.get(cleanId);
    if (known?.hasContent === false) return;

    // Start both expensive pieces before the user actually opens the overlay.
    ensureNotionRenderer().catch(() => {});
    loadNotionTargetPayload(cleanId).catch(() => {});
  }

  function bindLessonWarmup(node, pageId) {
    if (!node) return;
    const warm = () => warmLesson(pageId);
    node.addEventListener("pointerenter", warm, { once: true, passive: true });
    node.addEventListener("pointerdown", warm, { once: true, passive: true });
    node.addEventListener("focus", warm, { once: true, passive: true });
  }

  async function loadLegacyFallback(pageId) {
    const cleanId = String(pageId || "").replace(/-/g, "").toLowerCase();
    if (legacyFallbackCache.has(cleanId)) return legacyFallbackCache.get(cleanId);

    const file = NOTION_FALLBACK_FILES[cleanId];
    if (!file) {
      legacyFallbackCache.set(cleanId, null);
      return null;
    }

    const promise = (async () => {
      const url = new URL("../" + file, APP_ASSET_BASE).href;
      const response = await fetch(url, { cache: "force-cache" });
      if (!response.ok) throw new Error("fallback " + response.status);
      const text = await response.text();

      let data = null;
      if (file.includes("notion_courses_part")) {
        const marker = "window.NOTION_COURSES.push(...";
        const start = text.indexOf(marker);
        if (start >= 0) {
          let raw = text.slice(start + marker.length).trim();
          raw = raw.replace(/\);\s*$/, "");
          data = JSON.parse(raw).find(item => item.id === cleanId) || null;
        }
      } else if (file.endsWith("notion_ladders.js")) {
        const marker = "window.NOTION_LADDERS =";
        const start = text.indexOf(marker);
        if (start >= 0) {
          let raw = text.slice(start + marker.length).trim().replace(/;\s*$/, "");
          data = JSON.parse(raw).find(item => item.id === cleanId) || null;
        }
      } else if (file.endsWith("notion_child_pages.js")) {
        const marker = "window.NOTION_CHILD_PAGES =";
        const start = text.indexOf(marker);
        if (start >= 0) {
          let raw = text.slice(start + marker.length).trim().replace(/;\s*$/, "");
          data = JSON.parse(raw)[cleanId] || null;
        }
      }

      if (!data || !String(data.content || "").trim()) return null;
      return {
        title: String(data.title || ""),
        content: String(data.content || "")
      };
    })().catch(error => {
      console.warn("[Coding Course] static fallback unavailable", cleanId, error);
      return null;
    });

    legacyFallbackCache.set(cleanId, promise);
    const result = await promise;
    legacyFallbackCache.set(cleanId, result);
    return result;
  }

  function cancelRendersWithin(parent) {
    if (!parent) return;
    parent.dataset.notionRenderToken = "";
    for (const [host, render] of activePageRenders) {
      if (host === parent || parent.contains(host)) {
        render.controller.abort();
        host.dataset.notionRenderToken = "";
        activePageRenders.delete(host);
      }
    }
  }

  function applyLiveCatalog(catalog) {
    if (!catalog || !Array.isArray(catalog.items) || !catalog.items.length) return false;

    const domains = Array.isArray(catalog.domains) && catalog.domains.length
      ? catalog.domains
      : NOTION_DOMAIN_ORDER.slice();
    // A partial public Notion query may omit rows. Never erase known courses
    // unless the server explicitly verified a complete data-source enumeration.
    if (catalog.complete !== true) {
      const items = new Map(catalog.items.map(item => [item.id, item]));
      for (const [list, type] of [[NOTION_COURSES, "lecture"], [NOTION_LADDERS, "assignment"]]) {
        for (const item of list) {
          if (!items.has(item.id)) items.set(item.id, {...item, type, stale:true});
        }
      }
      catalog = {...catalog, items:[...items.values()]};
    }

    const signature = JSON.stringify([
      domains,
      catalog.items.map(item => [
        String(item.id || "").replace(/-/g, ""),
        item.type || "",
        String(item.title || ""),
        String(item.details || ""),
        item.difficulty == null ? null : Number(item.difficulty),
        Array.isArray(item.domains) ? item.domains : [],
        item.hasContent,
        item.stale === true,
        item.status || "",
        item.mastery || ""
      ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    ]);
    if (signature === liveCatalogSignature) return false;
    liveCatalogSignature = signature;

    NOTION_DOMAIN_ORDER.splice(0, NOTION_DOMAIN_ORDER.length, ...domains);

    const lectures = [];
    const ladders = [];

    catalog.items.forEach(item => {
      const id = String(item.id || "").replace(/-/g, "");
      if (!id) return;

      const domains = Array.isArray(item.domains) ? item.domains.filter(Boolean) : [];
      const fallback = STATIC_COURSE_FALLBACK.get(id) || STATIC_LADDER_FALLBACK.get(id) || {};
      const base = {
        ...fallback,
        id,
        title: String(item.title || fallback.title || "").trim(),
        details: String(item.details ?? fallback.details ?? "").trim(),
        difficulty: item.difficulty == null ? null : Number(item.difficulty),
        domains,
        domain: domains[0] || fallback.domain || "",
        status: item.status || "not started",
        mastery: item.mastery || "還沒上",
        hasContent: typeof item.hasContent === "boolean" ? item.hasContent : null,
        isPlaceholder: item.hasContent === false,
        live: item.stale !== true,
        stale: item.stale === true,
        notionUrl: item.notionUrl || fallback.notionUrl || ("https://app.notion.com/p/" + id),
        content: fallback.content || ""
      };

      if (item.type === "lecture") lectures.push(base);
      if (item.type === "assignment" && /^Problem Ladder\s*[—-]/i.test(base.title)) ladders.push(base);
    });

    if (!lectures.length) return false;

    const hasLiveLadders = ladders.length > 0;

    lectures.sort((a,b)=>String(a.title||"").localeCompare(String(b.title||""),"en",{numeric:true}));
    ladders.sort((a,b)=>String(a.title||"").localeCompare(String(b.title||""),"en",{numeric:true}));

    NOTION_COURSES.splice(0, NOTION_COURSES.length, ...lectures);
    if (hasLiveLadders || catalog.complete === true) NOTION_LADDERS.splice(0, NOTION_LADDERS.length, ...ladders);

    Object.keys(NOTION_DOMAIN_RELATIONS).forEach(key => delete NOTION_DOMAIN_RELATIONS[key]);
    NOTION_COURSES.forEach(course => {
      NOTION_DOMAIN_RELATIONS[course.id] = (course.domains || []).slice();
      course.domain = course.domains?.[0] || "";
    });

    rebuildCourseMap();
    return true;
  }

  function setCatalogStatus(catalog) {
    const el = document.getElementById("catalog-sync-status");
    if (!el) return;
    if (catalog?.complete) {
      el.textContent = "Notion 已同步";
      el.title = "已完整讀取 Notion 資料庫";
    } else if (catalog?.source === "notion-public" && catalog.verifiedCount > 0) {
      el.textContent = "Notion 部分同步 · 保留備份";
      el.title = "部分資料未能驗證，顯示已知課程，不會刪除備份";
    } else {
      el.textContent = "使用課程備份";
      el.title = "Notion 暫時無法完整讀取";
    }
  }

  async function loadLiveCatalog() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 55_000);
    try {
      const response = await fetch(LIVE_API_BASE + "/catalog", {
        cache: "no-cache",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("catalog " + response.status);
      const catalog = await response.json();
      setCatalogStatus(catalog);
      return applyLiveCatalog(catalog);
    } catch (error) {
      console.warn("[Coding Course] live catalog unavailable; using static fallback", error);
      setCatalogStatus(null);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  const NOTION_LECTURE_TO_ROADMAP = {
    "2f392ab7-6d40-80d7-a19a-f426c0398dce":"time-complexity",
    "2e392ab7-6d40-80f5-9f95-d0827281ae23":"complete-rec",
    "2f092ab7-6d40-8081-a00f-e22eef47cad3":"complete-rec",
    "2e392ab7-6d40-80e3-95f4-f494a3e8f880":"intro-ds",
    "2e392ab7-6d40-804a-8528-e27899e46dc3":"priority-queues",
    "2e392ab7-6d40-8002-8b6f-fbb7dc2b29ed":"intro-sets-maps",
    "2e392ab7-6d40-803e-83b7-ec46acf28ffb":"intro-sorting",
    "2e392ab7-6d40-806c-873a-c58c7f3d77a3":"intro-sorting",
    "33092ab7-6d40-808c-9a81-d540a6d662a1":"two-pointers",
    "33092ab7-6d40-8008-a0a7-c08a54a35c52":"binary-search",
    "36e92ab7-6d40-806b-bf5a-f50e80105a2b":"enumeration-bruteforce",
    "36e92ab7-6d40-8069-8f55-dbe8082655d6":"intro-greedy",
    "2e392ab7-6d40-8076-acd9-d02a39ee64f3":"basic-dp",
    "3e892ab7-6d40-8191-a979-d9f33c5f58c4":"knapsack",
    "2e392ab7-6d40-80a8-94fe-d635920f9c3c":"intro-graphs",
    "2e392ab7-6d40-801c-8e05-e50e3ef06c86":"intro-graphs",
    "33092ab7-6d40-80ee-9d38-f7836636d5fa":"shortest-path-basic",
    "33092ab7-6d40-8043-b128-e639a17c2484":"toposort",
    "33092ab7-6d40-80b5-be7b-eaa7cd896ef1":"intro-tree",
    "33092ab7-6d40-804a-8dda-e8a9c6090a1f":"mst",
    "33092ab7-6d40-8080-86f8-e08bc241b356":"tree-euler",
    "33092ab7-6d40-806a-80b9-c4a4d2d3fec0":"number-theory",
    "33092ab7-6d40-8075-bf02-c0aecbacaf15":"combinatorics",
    "33092ab7-6d40-80e7-9bad-f5a1f860fc8c":"prefix-sums",
    "33092ab7-6d40-809c-9543-d94c24efa37a":"monotonic-structures",
    "33092ab7-6d40-8019-9eaa-fc456a0f2fb7":"segment-tree",
    "3e892ab7-6d40-81c9-a9f7-dd9ac7bbb034":"fenwick-tree",
    "33092ab7-6d40-804a-8dda-e8a9c6090a1f":["dsu","mst"],
    "33092ab7-6d40-802f-813e-d4ca344b6864":"strongly-connected-components",
    "33092ab7-6d40-802e-8b3f-e81a23b44576":"rect-geo",
    "33092ab7-6d40-80e3-96c2-d21276ba88db":"hashing",
    "3e892ab7-6d40-81f8-ad7a-edb667c615ba":"string-suffix"
  };

  const roadmapToNotion = new Map();
  Object.entries(NOTION_LECTURE_TO_ROADMAP).forEach(([pageId, rawSlugs]) => {
    const id = pageId.replace(/-/g, "");
    const slugs = Array.isArray(rawSlugs) ? rawSlugs : [rawSlugs];
    slugs.forEach(slug => {
      const list = roadmapToNotion.get(slug) || [];
      if (!list.includes(id)) list.push(id);
      roadmapToNotion.set(slug, list);
    });
  });

  const NOTION_DOMAIN_META = {
    "00 Fundamentals": ["00", "Fundamentals"],
    "01 Complete Search & Simulation": ["01", "Complete Search"],
    "02 STL & Basic Data Structures": ["02", "STL / Basic DS"],
    "03 Sorting & Searching": ["03", "Sorting / Searching"],
    "04 Prefix Sums": ["04", "Prefix Sums"],
    "05 Greedy": ["05", "Greedy"],
    "06 Graphs": ["06", "Graphs"],
    "07 Trees": ["07", "Trees"],
    "08 Dynamic Programming": ["08", "DP"],
    "09 Data Structures & Range Queries": ["09", "Data Structures"],
    "10 Math": ["10", "Math"],
    "11 Geometry": ["11", "Geometry"],
    "12 Strings": ["12", "Strings"],
    "未歸類": ["•", "未歸類"]
  };


  function safeArray(raw) {
    try {
      const v = JSON.parse(raw || "[]");
      return Array.isArray(v) ? v : [];
    } catch (_) {
      return [];
    }
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function courseDisplayTitle(course) {
    return String((course && course.title) || "").trim();
  }


  function levelBand(score) {
    if (score == null || Number.isNaN(Number(score))) return "unknown";
    if (score <= 3) return "beginner";
    if (score <= 6) return "intermediate";
    return "advanced";
  }

  function notionDomainMeta(name) {
    const pair = NOTION_DOMAIN_META[name] || ["•", name || "Course"];
    return { name: name || "Course", icon: pair[0], short: pair[1] };
  }

  function notionDomainGroups() {
    const map = new Map();
    const ensure = name => {
      if (!map.has(name)) map.set(name, { domain: notionDomainMeta(name), courses: [], sample: "" });
      return map.get(name);
    };

    NOTION_DOMAIN_ORDER.forEach(ensure);
    NOTION_COURSES.forEach(course => {
      const names = course.domains && course.domains.length ? course.domains : ["未歸類"];
      names.forEach(name => {
        const group = ensure(name);
        group.courses.push(course);
        if (!group.sample) group.sample = course.title || "";
      });
    });

    const ordered = [];
    NOTION_DOMAIN_ORDER.forEach(name => {
      const group = map.get(name);
      if (group && group.courses.length) ordered.push(group);
    });
    Array.from(map.values()).forEach(group => {
      if (!NOTION_DOMAIN_ORDER.includes(group.domain.name) &&
          group.domain.name !== "未歸類" &&
          group.courses.length) ordered.push(group);
    });
    const unassigned = map.get("未歸類");
    if (unassigned && unassigned.courses.length) ordered.push(unassigned);
    ordered.forEach(group => {
      group.courses.sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), "en", { numeric: true }));
    });
    return ordered;
  }

  function courseForRoadmap(slug) {
    const ids = roadmapToNotion.get(slug) || [];
    for (const id of ids) {
      const course = notionCourseMap.get(id);
      if (course) return course;
    }
    return null;
  }

  function persist() {
    writeStorage(STORAGE.read, JSON.stringify(state.read));
  }

  function toast(message) {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove("show"), 1800);
  }

  function setTheme(mode) {
    state.theme = mode;
    writeStorage(STORAGE.theme, mode);
    const dark = mode === "dark" || (mode === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute("content", dark ? "#111111" : "#ffffff");
    const btn = document.getElementById("theme-toggle");
    if (btn) btn.textContent = dark ? "☀" : "◐";
    if (window.NotionXBridge && typeof window.NotionXBridge.setTheme === "function") {
      window.NotionXBridge.setTheme(dark);
    }
    document.dispatchEvent(new CustomEvent("course-theme-change", { detail: mode }));
  }

  window.setCourseTheme = setTheme;

  function showView(name, forceRender) {
    const valid = ["welcome", "home", "roadmap", "courses", "problems", "resources"];
    if (!valid.includes(name)) name = "home";
    const activeView = document.querySelector(".view.active")?.dataset.view;
    const viewChanged = activeView !== name;
    state.baseView = name;
    document.body.classList.toggle("welcome-active", name === "welcome");
    document.querySelectorAll(".view").forEach(el => el.classList.toggle("active", el.dataset.view === name));
    document.querySelectorAll("[data-nav]").forEach(el => el.classList.toggle("active", el.dataset.nav === name));
    if (!viewChanged && !forceRender && renderedViews.has(name)) return;
    window.scrollTo({ top: 0, behavior: "auto" });
    if (name === "welcome") {
      renderWelcome();
      if (window.CourseFX && typeof window.CourseFX.activateWelcome === "function") {
        window.CourseFX.activateWelcome();
      }
    } else if (window.CourseFX && typeof window.CourseFX.deactivateWelcome === "function") {
      window.CourseFX.deactivateWelcome();
    }
    if (name === "home") renderHome();
    if (name === "roadmap") renderRoadmap();
    if (name === "courses") renderCourses();
    if (name === "problems") renderProblems();
    if (name === "resources") renderResources();
    renderedViews.add(name);
  }

  function router() {
    const hash = location.hash || "#/welcome";
    const clean = hash.replace(/^#\/?/, "");
    const notionIdPattern = "(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})";
    const lessonMatch = clean.match(new RegExp(
      "^lesson/(" + notionIdPattern + ")(?:\\?block=(" + notionIdPattern + "))?(?:#(" + notionIdPattern + "))?$",
      "i"
    ));

    if (lessonMatch) {
      const base = state.baseView === "home" ? "courses" : state.baseView;
      showView(base);
      const pageId = compactNotionId(lessonMatch[1]);
      const blockId = compactNotionId(lessonMatch[2] || lessonMatch[3] || "");
      openLesson(pageId, false, blockId);
      return;
    }

    const parts = clean.split("/").filter(Boolean);

    if (parts[0] === "problems") {
      let p1 = parts[1] ? decodeURIComponent(parts[1]) : "";
      let p2 = parts[2] || "";
      if (p1 && !p2) {
        const all = getAllProblemLadders();
        const found = all.find(l => l.id === p1);
        if (found) {
          p2 = found.id;
          p1 = found.domain || (found.domains && found.domains[0]) || "";
        }
      }
      state.problemDomain = p1;
      state.problemLadder = p2;
      closeLesson(false);
      showView("problems", true);
      return;
    }

    closeLesson(false);
    showView(parts[0] || "welcome");
  }

  function renderWelcome() {
    const totalCourses = NOTION_COURSES.length;
    const totalDomains = NOTION_DOMAIN_ORDER.length;
    const doneCourses = state.read.filter(id => notionCourseMap.has(id)).length;
    const progress = totalCourses ? Math.round(doneCourses / totalCourses * 100) : 0;

    const stats = [
      ["welcome-course-count", totalCourses, ""],
      ["welcome-domain-count", totalDomains, ""],
      ["welcome-completed-count", doneCourses, ""],
      ["welcome-progress-count", progress, "%"]
    ];

    stats.forEach(([id, value, suffix]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.dataset.count = String(value);
      el.dataset.suffix = suffix;
    });

    const track = document.getElementById("welcome-domain-track");
    if (track) {
      const names = NOTION_DOMAIN_ORDER.length ? NOTION_DOMAIN_ORDER : notionDomainGroups().map(group => group.domain.name);
      const loop = [...names, ...names];
      track.innerHTML = loop.map(name => '<span>' + esc(name) + '</span>').join("");
    }

    if (window.CourseFX && typeof window.CourseFX.refreshWelcome === "function") {
      window.CourseFX.refreshWelcome();
    }
  }

  function renderHome() {
    const doneCourses = state.read.filter(id => notionCourseMap.has(id)).length;
    const progress = NOTION_COURSES.length ? Math.round(doneCourses / NOTION_COURSES.length * 100) : 0;
    document.getElementById("stat-topics").textContent = NOTION_COURSES.length;
    document.getElementById("stat-completed").textContent = doneCourses;
    document.getElementById("stat-progress").textContent = progress + "%";
    document.getElementById("stat-levels").textContent = NOTION_DOMAIN_ORDER.length;

    const groups = notionDomainGroups();
    const domainHost = document.getElementById("domain-cards");
    domainHost.innerHTML = "";
    groups.forEach(group => {
      const div = document.createElement("article");
      div.className = "domain-card";
      div.innerHTML =
        "<h3>" + esc(group.domain.name) + "</h3>" +
        '<div class="domain-count">' + group.courses.length + " 課</div>";
      div.addEventListener("click", () => {
        state.courseDomain = group.domain.name;
        location.hash = "#/courses";
      });
      domainHost.appendChild(div);
    });

    const next = NOTION_COURSES.find(course => !state.read.includes(course.id)) || NOTION_COURSES[0];
    const continueTitle = document.getElementById("continue-title");
    const continueDesc = document.getElementById("continue-desc");
    const continueBtn = document.getElementById("continue-btn");
    if (next) {
      continueTitle.textContent = courseDisplayTitle(next);
      continueDesc.hidden = true;
      continueDesc.textContent = "";
      continueBtn.hidden = false;
      bindLessonWarmup(continueBtn, next.id);
      continueBtn.onclick = () => openLesson(next.id, true);
    } else {
      continueTitle.textContent = "";
      continueDesc.hidden = true;
      continueBtn.hidden = true;
    }
  }

  function renderRoadmap() {
    const groups = notionDomainGroups();
    const filters = document.getElementById("roadmap-filters");
    filters.innerHTML = "";

    const all = document.createElement("button");
    all.className = "chip" + (state.roadmapFilter === "all" ? " active" : "");
    all.textContent = "全部單元";
    all.onclick = () => { state.roadmapFilter = "all"; renderRoadmap(); };
    filters.appendChild(all);

    groups.forEach(group => {
      const btn = document.createElement("button");
      btn.className = "chip" + (state.roadmapFilter === group.domain.name ? " active" : "");
      btn.textContent = group.domain.name;
      btn.onclick = () => { state.roadmapFilter = group.domain.name; renderRoadmap(); };
      filters.appendChild(btn);
    });

    const host = document.getElementById("roadmap-view");
    host.innerHTML = "";
    groups.forEach((group, index) => {
      if (state.roadmapFilter !== "all" && state.roadmapFilter !== group.domain.name) return;
      const completed = group.courses.filter(course => state.read.includes(course.id)).length;
      const block = document.createElement("section");
      block.className = "roadmap-level";

      const meta = document.createElement("div");
      meta.className = "roadmap-level-meta";
      const pct = group.courses.length ? Math.round(completed / group.courses.length * 100) : 0;
      meta.innerHTML =
        '<span class="eyebrow">Unit ' + String(index + 1).padStart(2, "0") + "</span>" +
        "<h2>" + esc(group.domain.name) + "</h2>" +
        "<p>" + group.courses.length + " 堂課</p>" +
        '<div class="level-progress"><div class="mini-progress"><span style="width:' + pct + '%"></span></div></div>';

      const nodes = document.createElement("div");
      nodes.className = "roadmap-nodes";
      group.courses.forEach(course => {
        const done = state.read.includes(course.id);
        const node = document.createElement("article");
        node.className = "roadmap-node" + (done ? " done" : "") + (course.isPlaceholder ? " coming-soon" : "");
        const badge = course.isPlaceholder
          ? '<span class="node-badge muted">Coming soon</span>'
          : (course.difficulty == null ? "" : '<span class="node-badge">難度 ' + esc(course.difficulty) + '/10</span>');
        node.innerHTML =
          '<div class="node-top"><h3>' + esc(courseDisplayTitle(course)) + "</h3>" + badge + "</div>" +
          (course.details ? "<p>" + esc(course.details) + "</p>" : "");
        bindLessonWarmup(node, course.id);
        node.onclick = () => openLesson(course.id, true);
        nodes.appendChild(node);
      });

      block.append(meta, nodes);
      host.appendChild(block);
    });
  }

  function renderCourses() {
    const groups = notionDomainGroups();
    const domainSelect = document.getElementById("course-domain");
    const domainSignature = groups.map(group => group.domain.name).join("\n");
    if (domainSelect.dataset.signature !== domainSignature) {
      domainSelect.innerHTML = '<option value="all">全部大單元</option>';
      groups.forEach(group => {
        const op = document.createElement("option");
        op.value = group.domain.name;
        op.textContent = group.domain.name;
        domainSelect.appendChild(op);
      });
      domainSelect.dataset.signature = domainSignature;
    }
    if (![...domainSelect.options].some(op => op.value === state.courseDomain)) state.courseDomain = "all";
    domainSelect.value = state.courseDomain;
    document.getElementById("course-level").value = state.courseLevel;
    document.getElementById("course-search").value = state.courseSearch;

    const q = state.courseSearch.trim().toLowerCase();
    const matches = course => {
      const text = courseSearchText(course);
      const band = course.difficulty == null ? null : levelBand(course.difficulty);
      return (!q || text.includes(q)) &&
        (state.courseLevel === "all" || band === state.courseLevel);
    };

    const host = document.getElementById("courses-grid");
    host.innerHTML = "";
    let shown = 0;

    groups.forEach(group => {
      if (state.courseDomain !== "all" && state.courseDomain !== group.domain.name) return;
      const courses = group.courses.filter(matches);
      if (!courses.length) return;
      shown += courses.length;

      const section = document.createElement("section");
      section.className = "unit-section";
      const heading = document.createElement("div");
      heading.className = "unit-heading";
      heading.innerHTML =
        '<div><span class="eyebrow">Unit</span><h2>' + esc(group.domain.name) + '</h2></div>' +
        '<span class="unit-count">' + courses.length + " lessons</span>";

      const grid = document.createElement("div");
      grid.className = "unit-course-grid";

      courses.forEach(course => {
        const card = document.createElement("article");
        card.className = "course-card" + (course.isPlaceholder ? " coming-soon" : "");
        const diff = course.difficulty;
        const bars = diff == null ? "" : Array.from({ length: 5 }, (_, i) =>
          '<i class="' + (i < Math.ceil(diff / 2) ? "on" : "") + '"></i>'
        ).join("");
        const relationTags = "";
        const difficultyTag = course.isPlaceholder
          ? '<span class="tag muted">Coming soon</span>'
          : (diff == null ? "" : '<span class="tag">難度 ' + esc(diff) + '/10</span>');
        const footer = diff == null ? "" :
          '<div class="course-footer"><div class="difficulty" title="難度 ' + esc(diff) + '/10">' + bars + '</div></div>';

        card.innerHTML =
          ((relationTags || difficultyTag) ? '<div class="tag-row">' + relationTags + difficultyTag + '</div>' : "") +
          "<h3>" + esc(courseDisplayTitle(course)) + "</h3>" +
          (course.details ? "<p>" + esc(course.details) + "</p>" : "") +
          footer;
        bindLessonWarmup(card, course.id);
        card.onclick = () => openLesson(course.id, true);
        grid.appendChild(card);
      });

      section.append(heading, grid);
      host.appendChild(section);
    });

    document.getElementById("course-empty").hidden = shown !== 0;

  }

  function renderProblems() {
    if (!unit00Promise) {
      ensureUnit00Snapshot().then(() => {
        if (state.baseView === "problems") renderProblems();
      });
    }
    if (!window.COMPETITION_LADDERS || !window.COMPETITION_LADDERS.length) {
      ensureCompetitionLadders().then(() => {
        if (state.baseView === "problems") renderProblems();
      });
    }

    const domainsHost = document.getElementById("ladder-domains");
    const unitsHost = document.getElementById("ladder-units");
    const page = document.getElementById("ladder-page");
    const content = document.getElementById("ladder-content");

    const allLadders = getAllProblemLadders();
    const selected = allLadders.find(item => item.id === state.problemLadder);

    domainsHost.hidden = Boolean(state.problemDomain);
    unitsHost.hidden = !state.problemDomain || Boolean(selected);
    page.hidden = !selected;

    if (!state.problemDomain) {
      cancelRendersWithin(content);
      if (window.NotionXBridge?.unmount) window.NotionXBridge.unmount(content);

      let html = "";

      // Section 1: 臺灣學科能力競賽 00～15 實戰題單 (324 題)
      const compLadders = window.COMPETITION_LADDERS || [];
      if (compLadders.length > 0) {
        const compDomainMap = new Map();
        compLadders.forEach(l => {
          const d = l.domain;
          if (!compDomainMap.has(d)) compDomainMap.set(d, { master: null, subs: [] });
          const entry = compDomainMap.get(d);
          if (l.id.endsWith("-master")) entry.master = l;
          else entry.subs.push(l);
        });

        const sortedDomains = Array.from(compDomainMap.keys()).sort((a, b) =>
          a.localeCompare(b, "en", { numeric: true })
        );

        html += '<div class="problem-domain-section">' +
          '<div class="problem-domain-heading"><h2>臺灣學科能力競賽 00～15 實戰題單 (324 題)</h2></div>';

        sortedDomains.forEach(domainName => {
          const entry = compDomainMap.get(domainName);
          const domainPath = "#/problems/" + encodeURIComponent(domainName);
          const countText = entry.subs.length + ' 個小單元 / 全單元精熟題單 →';
          html += '<a class="ladder-nav-row" href="' + domainPath + '">' +
            '<strong>' + esc(domainName) + '</strong>' +
            '<span>' + countText + '</span>' +
            '</a>';
        });

        html += '</div>';
      }

      // Section 2: Notion 課程延伸題單
      const notionGroups = notionDomainGroups();
      if (notionGroups.length > 0) {
        html += '<div class="problem-domain-section">' +
          '<div class="problem-domain-heading"><h2>Notion 課程延伸題單</h2></div>';

        notionGroups.forEach(group => {
          const domainName = group.domain.name;
          const domainPath = "#/problems/" + encodeURIComponent(domainName);
          const domainLadders = NOTION_LADDERS.filter(item =>
            (item.domains || []).includes(domainName) || item.domain === domainName
          );
          if (domainLadders.length > 0) {
            html += '<a class="ladder-nav-row" href="' + domainPath + '">' +
              '<strong>' + esc(domainName) + '</strong>' +
              '<span>' + domainLadders.length + ' 個小單元 →</span>' +
              '</a>';
          } else {
            html += '<div class="ladder-nav-row unavailable">' +
              '<strong>' + esc(domainName) + '</strong>' +
              '<span>準備中</span>' +
              '</div>';
          }
        });

        html += '</div>';
      }

      domainsHost.innerHTML = html || '<p class="empty-state">題庫正在載入…</p>';
      return;
    }

    // Checking domain
    const currentDomain = state.problemDomain;
    const compLaddersForDomain = (window.COMPETITION_LADDERS || []).filter(item =>
      item.domain === currentDomain ||
      (item.domains || []).includes(currentDomain) ||
      (/^\d{2}$/.test(currentDomain) && item.domain.startsWith(currentDomain + " "))
    );
    const isCompDomain = compLaddersForDomain.length > 0;
    const actualDomainName = isCompDomain
      ? compLaddersForDomain[0].domain
      : currentDomain;
    const domainPath = "#/problems/" + encodeURIComponent(actualDomainName);

    const notionGroup = isCompDomain
      ? null
      : notionDomainGroups().find(item =>
          item.domain.name === currentDomain ||
          (/^\d{2}$/.test(currentDomain) && item.domain.name.startsWith(currentDomain + " "))
        );

    if (!isCompDomain && !notionGroup) {
      unitsHost.hidden = false;
      unitsHost.innerHTML = '<a class="ladder-crumb" href="#/problems">← 返回大單元</a><p class="empty-state">找不到這個大單元。</p>';
      return;
    }

    if (!selected) {
      cancelRendersWithin(content);
      if (window.NotionXBridge?.unmount) window.NotionXBridge.unmount(content);
      unitsHost.innerHTML = '<a class="ladder-crumb" href="#/problems">← 返回大單元</a>' +
        '<h2>' + esc(actualDomainName) + '</h2>';

      if (isCompDomain) {
        const master = compLaddersForDomain.find(l => l.id.endsWith("-master"));
        if (master) {
          const row = document.createElement("a");
          row.className = "ladder-nav-row";
          row.href = domainPath + "/" + master.id;
          row.innerHTML = '<strong>🌟 ' + esc(master.title.replace(/^Problem Ladder\s*[—-]\s*/i, "")) + '</strong><span>開啟全單元精熟題單 →</span>';
          unitsHost.appendChild(row);
        }

        const subs = compLaddersForDomain
          .filter(l => !l.id.endsWith("-master"))
          .sort((a, b) => (a.title || "").localeCompare(b.title || "", "en", { numeric: true }));

        subs.forEach(sub => {
          const row = document.createElement("a");
          row.className = "ladder-nav-row";
          row.href = domainPath + "/" + sub.id;
          row.innerHTML = '<strong>' + esc(sub.title.replace(/^Problem Ladder\s*[—-]\s*/i, "")) + '</strong><span>開啟題單 →</span>';
          unitsHost.appendChild(row);
        });
      } else {
        const targetDomainName = notionGroup.domain.name;
        const notionLadders = NOTION_LADDERS.filter(item =>
          (item.domains || []).includes(targetDomainName) || item.domain === targetDomainName
        );
        const ladderByCode = new Map(notionLadders.map(item => [(item.title || "").match(/\b\d{2}-\d{2}\b/)?.[0], item]));
        const units = new Map((notionGroup.courses || []).map(course => [
          (course.title || "").match(/^\d{2}-\d{2}/)?.[0], course
        ]));
        notionLadders.forEach(ladder => {
          const code = (ladder.title || "").match(/\b\d{2}-\d{2}\b/)?.[0];
          if (code && !units.has(code)) units.set(code, {
            title: ladder.title.replace(/^Problem Ladder\s*[—-]\s*/i, "")
          });
        });
        [...units.values()].sort((a, b) => a.title.localeCompare(b.title, "en", { numeric: true })).forEach(course => {
          const code = (course.title || "").match(/^\d{2}-\d{2}/)?.[0];
          const ladder = ladderByCode.get(code);
          const row = document.createElement(ladder ? "a" : "div");
          row.className = "ladder-nav-row" + (ladder ? "" : " unavailable");
          if (ladder) row.href = domainPath + "/" + ladder.id;
          row.innerHTML = '<strong>' + esc(course.title) + '</strong><span>' +
            (ladder ? '開啟題單 →' : '準備中') + '</span>';
          unitsHost.appendChild(row);
        });
      }
      return;
    }

    // Selected ladder view
    const ladderDomain = selected.domain || (selected.domains && selected.domains[0]) || actualDomainName;
    document.getElementById("ladder-back").href = "#/problems/" + encodeURIComponent(ladderDomain);
    document.getElementById("ladder-title").textContent = selected.title.replace(/^Problem Ladder\s*[—-]\s*/i, "");
    const notionLink = document.getElementById("ladder-notion");
    if (selected.hackerrankUrl) {
      notionLink.href = selected.hackerrankUrl;
      notionLink.textContent = "在 HackerRank 練習 ↗";
    } else {
      notionLink.href = selected.notionUrl || ("https://app.notion.com/p/" + selected.id);
      notionLink.textContent = "在 Notion 編輯 ↗";
    }
    renderNotionPageInto(content, selected.id, selected.content || "", false, selected);
  }

  function renderResources() {
    const host = document.getElementById("template-grid");
    if (!TEMPLATES.length) {
      host.innerHTML = '<div class="empty-state">載入模板…</div>';
      ensureTemplates()
        .then(() => {
          if (state.baseView === "resources") renderResources();
        })
        .catch(error => {
          console.warn("[Coding Course] template data unavailable", error);
          host.innerHTML = '<div class="empty-state">模板載入失敗，請重新整理。</div>';
        });
      return;
    }

    host.innerHTML = "";
    const data = TEMPLATES.slice(0, 12);
    data.forEach(temp => {
      const card = document.createElement("article");
      card.className = "template-card";
      card.innerHTML = "<h3>" + esc(temp.title || temp.id) + "</h3>";
      host.appendChild(card);
    });
  }

  function openLesson(id, pushHash, blockId) {
    const requestedId = String(id || "").replace(/-/g, "").toLowerCase();
    let course = notionCourseMap.get(requestedId);
    if (!course) course = courseForRoadmap(id);

    // Notion child pages are not necessarily catalog lessons. Keep them inside
    // Coding Course and let the live page API render them in the same overlay.
    if (!course && /^[0-9a-f]{32}$/.test(requestedId)) {
      const fallbackPage = NOTION_CHILD_PAGES[requestedId] || {};
      course = {
        id: requestedId,
        title: fallbackPage.title || "載入課程內容…",
        details: "",
        difficulty: null,
        domains: [],
        domain: "",
        hasContent: true,
        isPlaceholder: false,
        live: item.stale !== true,
        stale: item.stale === true,
        isNotionSubpage: true,
        content: fallbackPage.content || ""
      };
    }

    if (!course) {
      toast("這堂課在 Coding Course 中沒有非空白內文");
      return;
    }

    state.activeTopic = { source: "notion", course };
    if (!course.isNotionSubpage) writeStorage(STORAGE.last, course.id);

    const domains = course.domains && course.domains.length ? course.domains : [];
    document.getElementById("lesson-breadcrumb").textContent =
      "Coding Course" + (domains.length ? " / " + domains.join(" / ") : "");
    document.getElementById("lesson-title").textContent = courseDisplayTitle(course);

    const desc = document.getElementById("lesson-desc");
    if (course.details) {
      desc.hidden = false;
      desc.textContent = course.details;
    } else {
      desc.hidden = true;
      desc.textContent = "";
    }

    let tags = "";
    if (course.difficulty != null) tags += '<span class="tag">難度 ' + esc(course.difficulty) + '/10</span>';
    document.getElementById("lesson-tags").innerHTML = tags;

    document.getElementById("lesson-prereq").style.display = "none";

    refreshLessonProgress();
    renderCourseContent(course, blockId);

    document.getElementById("lesson-overlay").classList.add("open");
    document.getElementById("lesson-overlay").setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";

    if (pushHash) {
      history.pushState(null, "", "#/lesson/" + encodeURIComponent(course.id) + (blockId ? "?block=" + encodeURIComponent(blockId) : ""));
    }
  }

  function closeLesson(pushHash) {
    const overlay = document.getElementById("lesson-overlay");
    if (!overlay.classList.contains("open") && !state.activeTopic) return;
    overlay.classList.remove("open");
    overlay.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    const lessonHost = document.getElementById("lesson-content");
    cancelRendersWithin(lessonHost);
    if (window.NotionXBridge?.unmount) window.NotionXBridge.unmount(lessonHost);
    state.activeTopic = null;
    if (pushHash) location.hash = state.baseView === "problems"
      ? "#/problems/" + encodeURIComponent(state.problemDomain) + (state.problemLadder ? "/" + state.problemLadder : "")
      : "#/" + state.baseView;
  }

  function refreshLessonProgress() {
    if (!state.activeTopic || !state.activeTopic.course) return;
    const id = state.activeTopic.course.id;
    const marked = state.read.includes(id);
    document.getElementById("lesson-progress-label").textContent = marked ? "已完成" : "未開始";
    document.getElementById("lesson-progress-fill").style.width = marked ? "100%" : "0%";
    const btn = document.getElementById("lesson-mark");
    btn.textContent = marked ? "✓ 已完成" : "標記已完成";
  }

  function toggleLessonComplete() {
    if (!state.activeTopic || !state.activeTopic.course) return;
    const id = state.activeTopic.course.id;
    if (state.read.includes(id)) state.read = state.read.filter(x => x !== id);
    else state.read.push(id);
    persist();
    refreshLessonProgress();
    renderHome();
    renderRoadmap();
    toast(state.read.includes(id) ? "課程已完成" : "已取消完成");
  }

  function normalizeNotionMath(markdown) {
    return String(markdown || "")
      .replace(/\$\`([^\`\n]+)\`\$/g, (_, body) => "$" + body + "$");
  }

  function protectMarkdownCode(markdown) {
    const stash = [];
    const hold = value => {
      const id = stash.push(value) - 1;
      return "\uE000" + id + "\uE001";
    };
    let text = String(markdown || "");
    text = text.replace(/```[\s\S]*?```/g, hold);
    text = text.replace(/\$\$[\s\S]*?\$\$/g, hold);
    text = text.replace(/\\\[[\s\S]*?\\\]/g, hold);
    text = text.replace(/\\\([^\n]*?\\\)/g, hold);
    text = text.replace(/\$[^$\n]+\$/g, hold);
    text = text.replace(/`[^`\n]*`/g, hold);
    return {
      text,
      restore(value) {
        return value.replace(/\uE000(\d+)\uE001/g, (_, id) => stash[Number(id)] || "");
      }
    };
  }

  function convertNotionToggleHeadings(markdown) {
    const lines = String(markdown || "").split("\n");
    const out = [];
    const stack = [];

    lines.forEach(originalLine => {
      const trimmed = originalLine.trim();
      if (!trimmed || trimmed === "<empty-block/>") {
        out.push(originalLine);
        return;
      }

      let tabs = 0;
      while (tabs < originalLine.length && originalLine[tabs] === "\t") {
        tabs++;
      }

      while (stack.length && tabs < stack[stack.length - 1].depth) {
        out.push("\n</details>\n");
        stack.pop();
      }

      let line = originalLine.slice(tabs);

      const toggle = line.match(/^(#{1,6})\s+(.+?)\s*\{toggle\s*=\s*["']true["']\}\s*$/i);
      const heading = toggle || line.match(/^(#{1,6})\s+/);
      const level = heading ? heading[1].length : null;

      if (level != null) {
        while (stack.length && stack[stack.length - 1].level >= level) {
          out.push("\n</details>\n");
          stack.pop();
        }
      }

      if (toggle) {
        out.push('<details class="notion-toggle notion-toggle-h' + level + '">\n<summary>' + toggle[2].trim() + "</summary>\n");
        stack.push({ level, depth: tabs + 1 });
      } else {
        out.push(line);
      }
    });

    while (stack.length) {
      out.push("\n</details>\n");
      stack.pop();
    }
    return out.join("\n");
  }

  function deindentNotionDetails(markdown) {
    const lines = String(markdown || "").split("\n");
    const out = [];
    let depth = 0;

    lines.forEach(originalLine => {
      const trimmed = originalLine.trimStart();
      const closing = /^<\/details\s*>/i.test(trimmed);
      if (closing) depth = Math.max(0, depth - 1);

      let line = originalLine;
      let removeTabs = depth;
      while (removeTabs > 0 && line.startsWith("\t")) {
        line = line.slice(1);
        removeTabs--;
      }
      out.push(line);

      if (/^<details(?:\s|>)/i.test(trimmed)) depth++;
    });

    return out.join("\n");
  }

  function isolateNotionHtmlBlocks(markdown) {
    return String(markdown || "")
      .replace(/(^|\n)[ \t]*(<table\b)/gi, "$1\n\n$2")
      .replace(/<\/table>[ \t]*(?=\n|$)/gi, "</table>\n\n")
      .replace(/(^|\n)[ \t]*(<details\b[^>]*>)/gi, "$1\n\n$2\n")
      .replace(/<\/summary>[ \t]*(?=\n|$)/gi, "</summary>\n\n")
      .replace(/(^|\n)[ \t]*(<\/details>[ \t]*)/gi, "$1\n\n$2\n\n")
      .replace(/(^|\n)[ \t]*(```)/g, "$1\n\n$2")
      .replace(/(```)[ \t]*(?=\n|$)/g, "$1\n\n");
  }

  function normalizeNotionLayoutBlocks(markdown) {
    return String(markdown || "")
      // Legacy Notion exports use non-HTML layout tags. Convert them before
      // marked sees the document so tags never leak as literal text.
      .replace(/<callout(?:\s+icon=["']([^"']*)["'])?\s*>/gi, (_, icon) =>
        '<div class="notion-callout">' +
        (icon ? '<span class="notion-callout-icon">' + esc(icon) + '</span>' : '') +
        '<div class="notion-callout-body">')
      .replace(/<\/callout>/gi, '</div></div>')
      .replace(/<columns\s*>/gi, '<div class="notion-columns">')
      .replace(/<\/columns>/gi, '</div>')
      .replace(/<column\s*>/gi, '<div class="notion-column">')
      .replace(/<\/column>/gi, '</div>');
  }

  function escapeNonHtmlAngles(markdown) {
    const allowed = new Set([
      "a","abbr","b","blockquote","br","code","col","colgroup","dd","del","details","div","dl","dt",
      "em","figure","figcaption","h1","h2","h3","h4","h5","h6","hr","i","img","kbd","li","mark",
      "ol","p","pre","s","small","span","strong","sub","summary","sup","table","tbody","td","tfoot",
      "th","thead","tr","u","ul"
    ]);
    let text = String(markdown || "").replace(/<(?=[^a-zA-Z/!]|$)/g, "&lt;");
    text = text.replace(/<([^<>\n]+)>/g, (full, inner) => {
      const cleaned = inner.trim().replace(/^\//, "").trim();
      const nameMatch = cleaned.match(/^([a-zA-Z][\w-]*)\b/);
      const name = nameMatch ? nameMatch[1].toLowerCase() : "";
      if (allowed.has(name) || inner.startsWith("!--")) return full;
      return "&lt;" + inner + "&gt;";
    });
    return text;
  }

  function notionRouteFromUrl(url) {
    const raw = String(url || "").trim();
    const isNotionAbsolute = /^https?:\/\/(?:www\.)?(?:app\.)?notion\.(?:so|com)\//i.test(raw);
    const isNotionRelative = /^\/p\//i.test(raw);
    if (!isNotionAbsolute && !isNotionRelative) return "";

    try {
      const parsed = new URL(raw, location.href);
      if (isNotionAbsolute && !/(^|\.)notion\.(?:so|com)$/i.test(parsed.hostname)) return "";

      const path = decodeURIComponent(parsed.pathname || "");
      const pageIds = path.match(
        /(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?=$|\/)/ig
      );
      const pageId = pageIds?.[pageIds.length - 1]?.replace(/-/g, "").toLowerCase();
      const blockMatch = parsed.hash.match(
        /^#([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i
      );
      const blockId = blockMatch ? blockMatch[1].replace(/-/g, "").toLowerCase() : "";

      return pageId
        ? "#/lesson/" + pageId + (blockId ? "?block=" + blockId : "")
        : "";
    } catch (_) {
      return "";
    }
  }

  function routeNotionPageUrl(url) {
    return notionRouteFromUrl(url) || url;
  }

  function preprocessNotionMarkdown(markdown) {
    let text = normalizeNotionMath(markdown);

    text = text.replace(/<empty-block\s*\/>/gi, "");

    text = text.replace(
      /<(?:page)\s+url="([^"]*)"\s*>([\s\S]*?)<\/page>/gi,
      (_, url, label) => '<a class="notion-page-block" href="' + routeNotionPageUrl(url) + '">' + label.trim() + '<span>↗</span></a>'
    );
    text = text.replace(
      /<mention-page\s+url="([^"]*)"\s*>([\s\S]*?)<\/mention-page>/gi,
      (_, url, label) => '<a class="notion-mention" href="' + routeNotionPageUrl(url) + '">' + label.trim() + "</a>"
    );
    text = text.replace(
      /<embed\s+src="([^"]*)"\s*>\s*<\/embed>/gi,
      (_, src) => src ? '<a class="notion-attachment" href="' + src + '">Embed ↗</a>' : ""
    );
    text = text.replace(
      /<unknown\s+url="([^"]*)"\s+alt="([^"]*)"\s*\/>/gi,
      (_, url, alt) => {
        const label = alt && alt.toLowerCase() !== "button" ? alt : "開啟";
        return '<a class="notion-button-block" href="' + routeNotionPageUrl(url) + '">' + label + " ↗</a>";
      }
    );
    text = text.replace(
      /<(file|pdf)\s+src="([^"]*)"\s*>\s*<\/\1>/gi,
      (_, kind, src) => {
        const label = kind.toUpperCase();
        if (src) return '<a class="notion-attachment" href="' + src + '">' + label + " ↗</a>";
        return '<span class="notion-attachment notion-attachment-empty">' + label + "</span>";
      }
    );

    text = normalizeNotionLayoutBlocks(text);
    text = convertNotionToggleHeadings(text);
    text = deindentNotionDetails(text);
    const protectedCode = protectMarkdownCode(text);
    text = protectedCode.text;
    text = isolateNotionHtmlBlocks(text);
    text = escapeNonHtmlAngles(text);
    text = protectedCode.restore(text);
    text = isolateNotionHtmlBlocks(text);
    return text;
  }

  let notionRenderCounter = 0;

  function renderLessonPlaceholder(host, title) {
    if (window.NotionXBridge?.unmount) window.NotionXBridge.unmount(host);
    host.className = "lesson-placeholder";
    host.innerHTML =
      '<div class="lesson-placeholder-mark">Coming soon</div>' +
      '<h2>' + esc(title || "這堂課") + '</h2>' +
      '<p>Notion 已建立課程空殼；內容補上後，這裡會自動顯示，不需要再 push 網站。</p>';
    const toc = document.getElementById("lesson-toc");
    if (toc) toc.innerHTML = "";
  }

  function renderLessonError(host, course, message) {
    if (window.NotionXBridge?.unmount) window.NotionXBridge.unmount(host);
    host.className = "lesson-load-error";
    host.innerHTML =
      '<strong>內容暫時載入失敗</strong>' +
      '<p>' + esc(message || "請稍後再試。") + '</p>' +
      '<button type="button" class="btn small ghost">重新載入</button>';
    host.querySelector("button")?.addEventListener("click", () => {
      if (host === document.getElementById("ladder-content")) {
        pagePayloadCache.delete(course.id);
        renderProblems();
      } else {
        renderCourseContent(course);
      }
    });
  }

  async function renderNotionPageInto(host, pageId, fallbackMarkdown, makeToc, courseMeta, blockId) {
    const token = String(++notionRenderCounter);
    host.dataset.notionRenderToken = token;

    activePageRenders.get(host)?.controller.abort();

    if (window.NotionXBridge?.unmount) window.NotionXBridge.unmount(host);

    if (courseMeta?.staticOnly && String(fallbackMarkdown || "").trim()) {
      host.className = "markdown-body";
      if (!window.marked) {
        await ensureNotionRenderer().catch(console.warn);
      }
      renderNotionMarkdownInto(host, fallbackMarkdown, makeToc);
      return;
    }

    // A cached placeholder is not authoritative; attempt live loading.
    host.className = "notion-live-host";
    host.innerHTML =
      '<div class="notion-loading" aria-label="載入課程內容">' +
      '<i></i><i></i><i></i><i></i>' +
      '</div>';

    const controller = new AbortController();
    activePageRenders.set(host, { token, controller });
    const timer = setTimeout(() => controller.abort(), 45000);
    let rendererError = null;
    const rendererReady = ensureNotionRenderer().catch(error => {
      rendererError = error;
    });

    let previewCancelled = false;
    const fallbackPreview = (async () => {
      await new Promise(resolve => setTimeout(resolve, 450));
      if (previewCancelled || host.dataset.notionRenderToken !== token) return;

      const legacy = String(fallbackMarkdown || "").trim()
        ? { title: courseMeta?.title || "", content: String(fallbackMarkdown) }
        : await loadLegacyFallback(pageId);
      if (!legacy?.content || previewCancelled || host.dataset.notionRenderToken !== token) return;

      await rendererReady;
      if (rendererError || previewCancelled || host.dataset.notionRenderToken !== token) return;

      // Show a fast same-origin snapshot while the live Notion request is still
      // running. The live recordMap replaces this as soon as it arrives.
      host.className = "markdown-body notion-snapshot-preview";
      renderNotionMarkdownInto(host, legacy.content, makeToc);
      if (host === document.getElementById("lesson-content") && legacy.title && courseMeta?.title) {
        const title = document.getElementById("lesson-title");
        if (title && /^載入課程內容/.test(title.textContent || "")) title.textContent = legacy.title;
      }
    })().catch(error => {
      console.warn("[Coding Course] snapshot preview unavailable", pageId, error);
    });

    try {
      const cleanId = String(pageId || "").replace(/-/g, "").toLowerCase();
      const payload = await loadNotionTargetPayload(cleanId, Boolean(courseMeta?.fresh));
      const resolvedBlockId = blockId || payload.blockId || "";
      previewCancelled = true;
      await rendererReady;
      if (rendererError) throw rendererError;

      if (host.dataset.notionRenderToken !== token) return;

      const lessonHost = document.getElementById("lesson-content");
      if (host === lessonHost && state.activeTopic?.course?.id === cleanId && payload.title) {
        courseMeta.title = String(payload.title);
        const title = document.getElementById("lesson-title");
        if (title) title.textContent = courseMeta.title;
      }

      if (payload.hasContent === false) {
        if (String(fallbackMarkdown || "").trim()) {
          host.className = "markdown-body";
          renderNotionMarkdownInto(host, fallbackMarkdown, makeToc);
        } else {
          renderLessonPlaceholder(host, courseMeta?.title || payload.title);
        }
        return;
      }

      if (typeof payload.markdown === "string") {
        host.className = "markdown-body";
        renderOfficialMarkdown(host, payload.markdown, makeToc);
        if (payload.truncated) {
          const note = document.createElement("p");
          note.textContent = "部分 Notion 區塊未能同步，請至原始 Notion 頁面查看全文。";
          host.prepend(note);
        }
        return;
      }

      if (!window.NotionXBridge || typeof window.NotionXBridge.render !== "function") {
        throw new Error("Notion renderer 尚未載入");
      }

      host.replaceChildren();
      host.className = "notion-live-host";
      const ok = window.NotionXBridge.render(host, payload.blockMap, {
        onReady: () => {
          if (host.dataset.notionRenderToken !== token) return;
          if (makeToc) buildToc(host);
          if (resolvedBlockId) scrollToNotionBlock(host, resolvedBlockId);
        },
        onError: error => {
          if (host.dataset.notionRenderToken !== token) return;
          console.error("[Coding Course] Notion render failed", cleanId, error);
          setTimeout(() => {
            if (host.dataset.notionRenderToken === token) {
              renderNotionFallback(host, fallbackMarkdown, makeToc, courseMeta, cleanId, token).catch(() => {});
            }
          }, 0);
        }
      });
      if (!ok) throw new Error("Notion blockMap 無法渲染");
    } catch (error) {
      if (host.dataset.notionRenderToken !== token) return;
      console.warn("[Coding Course] live page unavailable", pageId, error);

      await rendererReady;
      if (host.dataset.notionRenderToken === token) {
        await renderNotionFallback(host, fallbackMarkdown, makeToc, courseMeta, pageId, token);
      }
    } finally {
      clearTimeout(timer);
      if (activePageRenders.get(host)?.token === token) activePageRenders.delete(host);
    }
  }

  async function renderNotionFallback(host, fallbackMarkdown, makeToc, courseMeta, pageId, token) {
    if (window.NotionXBridge?.unmount) window.NotionXBridge.unmount(host);

    let markdown = String(fallbackMarkdown || "").trim();
    let fallbackTitle = "";
    if (!markdown) {
      const legacy = await loadLegacyFallback(pageId);
      markdown = String(legacy?.content || "").trim();
      fallbackTitle = String(legacy?.title || "");
    }

    if (host.dataset.notionRenderToken !== token) return;

    if (markdown) {
      host.className = "markdown-body notion-static-fallback";
      renderNotionMarkdownInto(host, markdown, makeToc);
      if (fallbackTitle && host === document.getElementById("lesson-content")) {
        const title = document.getElementById("lesson-title");
        if (title && /^載入課程內容/.test(title.textContent || "")) title.textContent = fallbackTitle;
      }
    } else if (courseMeta?.hasContent === false) {
      renderLessonPlaceholder(host, courseMeta?.title);
    } else {
      renderLessonError(host, courseMeta || { id: pageId }, "暫時無法取得 Notion 內容，請稍後重試。");
    }
  }


  function renderOfficialMarkdown(host, markdown, makeToc) {
    // Render API-supplied markdown without allowing arbitrary embedded HTML,
    // executable URLs, event handlers, forms, or active content.
    const html = window.marked?.parse(String(markdown || ""));
    if (!html) { host.textContent = markdown; return; }
    const doc = new DOMParser().parseFromString(html, "text/html");
    const allowed = new Set("P H1 H2 H3 H4 H5 H6 A IMG UL OL LI BLOCKQUOTE PRE CODE STRONG EM B I S DEL BR HR TABLE THEAD TBODY TR TH TD DETAILS SUMMARY SPAN DIV".split(" "));
    for (const element of [...doc.body.querySelectorAll("*")]) {
      if (!allowed.has(element.tagName)) { element.replaceWith(doc.createTextNode(element.textContent || "")); continue; }
      for (const attr of [...element.attributes]) {
        const name = attr.name.toLowerCase();
        if (name === "href" || name === "src") {
          try {
            const url = new URL(attr.value, location.origin);
            if (!["https:", "http:"].includes(url.protocol)) element.removeAttribute(name);
          } catch { element.removeAttribute(name); }
        } else if (!["alt", "title", "class", "colspan", "rowspan", "start", "open"].includes(name)) {
          element.removeAttribute(name);
        }
      }
      if (element.tagName === "A") element.setAttribute("rel", "noopener noreferrer");
    }
    host.replaceChildren(...doc.body.childNodes);
    enhanceCodeBlocks(host);
    renderLessonMath(host);
    if (makeToc) buildToc(host);
  }

  function renderNotionMarkdownInto(host, markdown, makeToc) {
    const source = String(markdown || "");
    if (!source.trim()) {
      host.innerHTML = "";
      if (makeToc) buildToc(host);
      return;
    }

    if (window.marked) {
      window.marked.setOptions({ gfm: true, breaks: false });
      host.innerHTML = window.marked.parse(preprocessNotionMarkdown(source));
    } else {
      host.textContent = source;
    }

    enhanceNotionDetails(host);
    enhanceNotionInlineBlocks(host);
    enhanceCodeBlocks(host);
    renderLessonMath(host);
    if (makeToc) buildToc(host);
  }

  function renderCourseContent(course, blockId) {
    renderNotionPageInto(
      document.getElementById("lesson-content"),
      course.id,
      course.content || "",
      true,
      course,
      blockId
    );
  }

  function enhanceNotionDetails(host) {
    if (!window.marked) return;

    const parseTextRun = nodes => {
      const source = nodes.map(node => node.textContent || "").join("");
      const fragment = document.createDocumentFragment();

      if (!source.trim()) {
        nodes.forEach(node => fragment.appendChild(node));
        return fragment;
      }

      // These text nodes are the raw Markdown left inside the <details>
      // HTML block by marked. Remove them before appending the parsed result;
      // otherwise both the raw source and rendered Markdown remain visible.
      nodes.forEach(node => node.remove());

      const holder = document.createElement("div");
      holder.innerHTML = window.marked.parse(preprocessNotionMarkdown(source));
      while (holder.firstChild) fragment.appendChild(holder.firstChild);
      return fragment;
    };

    const process = detail => {
      if (!detail || detail.dataset.notionReady === "1") return;
      const summary = detail.querySelector(":scope > summary");
      if (!summary) return;

      if (window.marked.parseInline) {
        summary.innerHTML = window.marked.parseInline(summary.textContent.trim());
      }

      const body = document.createElement("div");
      body.className = "notion-toggle-body";

      // Do not serialize already-rendered DOM back into Markdown.
      // Re-parsing outerHTML double-escapes code and exposes closing tags.
      const nodes = Array.from(detail.childNodes).filter(node => node !== summary);
      let textRun = [];

      const flushTextRun = () => {
        if (!textRun.length) return;
        body.appendChild(parseTextRun(textRun));
        textRun = [];
      };

      nodes.forEach(node => {
        if (node.nodeType === Node.TEXT_NODE) {
          textRun.push(node);
          return;
        }

        flushTextRun();
        body.appendChild(node);
      });
      flushTextRun();

      detail.appendChild(body);
      detail.classList.add("notion-toggle");
      detail.dataset.notionReady = "1";

      Array.from(body.querySelectorAll("details")).forEach(process);
    };

    Array.from(host.querySelectorAll("details"))
      .filter(detail => !detail.parentElement.closest("details"))
      .forEach(process);
  }

  function enhanceNotionInlineBlocks(host) {
    if (window.marked && window.marked.parseInline) {
      const renderTextNodes = root => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);

        nodes.forEach(node => {
          const parent = node.parentElement;
          if (!parent || parent.closest("pre,code,a,.katex")) return;
          const raw = node.textContent || "";
          if (!raw || raw.includes("$") || !/[\*\_~`\[]/.test(raw)) return;

          const html = window.marked.parseInline(raw);
          if (html === raw) return;
          const template = document.createElement("template");
          template.innerHTML = html;
          node.replaceWith(template.content);
        });
      };

      host.querySelectorAll("td,th,span[color]").forEach(renderTextNodes);
    }

    const colors = {
      gray:"#787774", brown:"#9f6b53", orange:"#d9730d", yellow:"#cb912f",
      green:"#448361", blue:"#337ea9", purple:"#9065b0", pink:"#c14c8a", red:"#d44c47"
    };
    const backgrounds = {
      gray:"#ebeced", brown:"#e9e5e3", orange:"#faebdd", yellow:"#fbf3db",
      green:"#ddedea", blue:"#ddebf1", purple:"#eae4f2", pink:"#f4dfeb", red:"#fbe4e4"
    };

    host.querySelectorAll("span[color]").forEach(span => {
      const value = (span.getAttribute("color") || "").toLowerCase();
      if (value.endsWith("_background")) {
        const key = value.replace("_background", "");
        if (backgrounds[key]) span.style.background = backgrounds[key];
        span.classList.add("notion-color-background");
      } else if (colors[value]) {
        span.style.color = colors[value];
      } else if (/^#[0-9a-f]{3,8}$/i.test(value)) {
        span.style.color = value;
      }
    });

    host.querySelectorAll("a").forEach(a => {
      const rawHref = a.getAttribute("href") || "";
      const routedHref = routeNotionPageUrl(rawHref);
      if (routedHref !== rawHref) a.setAttribute("href", routedHref);

      const finalHref = a.getAttribute("href") || "";
      if (/^https?:/i.test(finalHref)) {
        a.target = "_blank";
        a.rel = "noreferrer";
      } else {
        a.removeAttribute("target");
        a.removeAttribute("rel");
      }
    });

    host.querySelectorAll("img").forEach(img => {
      try {
        const source = new URL(img.getAttribute("src"), location.href);
        if (source.hostname.startsWith("prod-files-secure.s3.")) {
          const imageId = source.pathname.match(/\/[0-9a-f-]{36}\/([0-9a-f-]{36})\/[^/]+$/i)?.[1]?.toLowerCase();
          const mirror = window.NOTION_IMAGE_MIRROR?.[imageId];
          if (mirror) img.src = new URL(mirror, APP_ASSET_BASE).href;
          else img.replaceWith(document.createTextNode("圖片暫時無法載入"));
        }
      } catch (_) {}
      img.loading = "lazy";
      img.decoding = "async";
    });

    host.querySelectorAll("table").forEach(table => {
      if (table.parentElement && table.parentElement.classList.contains("notion-table-wrap")) return;
      const wrap = document.createElement("div");
      wrap.className = "notion-table-wrap";
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
  }

  function enhanceCodeBlocks(host) {
    host.querySelectorAll("pre").forEach(pre => {
      const code = pre.querySelector("code");
      if (!code) return;

      let language = "";
      const langClass = Array.from(code.classList).find(name => name.startsWith("language-"));
      if (langClass) language = langClass.slice(9).trim().toLowerCase();

      if (["c++", "cpp", "cplusplus"].includes(language)) language = "cpp";
      if (["plain", "plain-text", "plain text", "text", "txt"].includes(language)) language = "plaintext";

      const source = code.textContent || "";
      const looksCpp = /#include\s*[<"]|\bstd::|\b(?:cin|cout)\s*>>?|\bvector\s*</.test(source) ||
        /\b(?:int|long long|void)\s+\w+\s*\([^)]*\)\s*\{/.test(source);

      if ((!language || language === "plaintext") && looksCpp) language = "cpp";

      code.className = language ? "language-" + language : "language-plaintext";

      if (window.hljs) {
        try {
          if (language === "plaintext") {
            code.classList.add("hljs");
          } else {
            window.hljs.highlightElement(code);
          }
        } catch (_) {
          code.classList.add("hljs");
        }
      }

      const shell = document.createElement("div");
      shell.className = "code-block";
      const toolbar = document.createElement("div");
      toolbar.className = "code-toolbar";

      const label = document.createElement("span");
      label.textContent = language === "cpp" ? "C++" :
        language === "javascript" || language === "js" ? "JavaScript" :
        language === "plaintext" || !language ? "Text" : language;

      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy";
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(source);
          copy.textContent = "Copied";
          setTimeout(() => { copy.textContent = "Copy"; }, 1200);
        } catch (_) {
          copy.textContent = "Copy failed";
          setTimeout(() => { copy.textContent = "Copy"; }, 1200);
        }
      });

      toolbar.append(label, copy);
      pre.parentNode.insertBefore(shell, pre);
      shell.append(toolbar, pre);
    });
  }

  function renderLessonMath(host) {
    const run = () => {
      if (typeof window.renderMathInElement !== "function") return false;
      try {
        window.renderMathInElement(host, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "\\[", right: "\\]", display: true },
            { left: "\\(", right: "\\)", display: false },
            { left: "$", right: "$", display: false }
          ],
          ignoredTags: ["script", "noscript", "style", "textarea", "pre", "code", "option"],
          ignoredClasses: ["katex", "hljs"],
          throwOnError: false,
          strict: "ignore"
        });
        return true;
      } catch (_) {
        return false;
      }
    };

    if (run()) return;
    let tries = 0;
    const retry = setInterval(() => {
      tries++;
      if (run() || tries >= 20) clearInterval(retry);
    }, 100);
  }

  function buildToc(host) {
    const toc = document.getElementById("lesson-toc");
    toc.innerHTML = "";
    const headings = host.querySelectorAll("h1,h2,h3,.notion-h1,.notion-h2,.notion-h3");
    headings.forEach((h, idx) => {
      if (!h.id) h.id = "lesson-section-" + idx;
      const a = document.createElement("a");
      a.href = location.hash;
      const clone = h.cloneNode(true);
      clone.querySelectorAll(".notion-link-mention-preview, .notion-header-anchor").forEach(el => el.remove());
      a.textContent = clone.textContent.trim();
      const level = h.matches("h3,.notion-h3") ? 3 : (h.matches("h2,.notion-h2") ? 2 : 1);
      a.style.paddingLeft = (level - 1) * 9 + "px";
      a.addEventListener("click", event => {
        event.preventDefault();
        h.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      toc.appendChild(a);
    });
    if (!headings.length) toc.innerHTML = '<span style="font-size:11px;color:var(--muted)">本篇沒有額外章節。</span>';
  }

  function scrollToNotionBlock(host, blockId) {
    const targetId = String(blockId || "").replace(/-/g, "").toLowerCase();
    if (!targetId) return;
    const target = Array.from(host.querySelectorAll("[id]")).find(node =>
      String(node.id || "").replace(/-/g, "").toLowerCase() === targetId
    );
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function setupSearch() {
    const modal = document.getElementById("search-modal");
    const input = document.getElementById("global-search");
    const results = document.getElementById("search-results");
    const open = () => {
      modal.classList.add("open");
      modal.setAttribute("aria-hidden", "false");
      input.value = "";
      results.innerHTML = '<div class="empty-state">輸入關鍵字搜尋課程。</div>';
      setTimeout(() => input.focus(), 0);
    };
    const close = () => {
      modal.classList.remove("open");
      modal.setAttribute("aria-hidden", "true");
    };

    document.getElementById("search-open").onclick = open;
    document.getElementById("search-close").onclick = close;
    modal.addEventListener("click", e => { if (e.target === modal) close(); });
    document.addEventListener("keydown", e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open();
      }
      if (e.key === "Escape") {
        close();
        if (document.getElementById("lesson-overlay").classList.contains("open")) closeLesson(true);
      }
    });

    input.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      results.innerHTML = "";
      if (!q) {
        results.innerHTML = '<div class="empty-state">輸入關鍵字搜尋課程。</div>';
        return;
      }

      const courseResults = NOTION_COURSES.filter(course =>
        courseSearchText(course).includes(q)
      ).slice(0, 8);
      courseResults.forEach(course => {
        const item = document.createElement("div");
        item.className = "search-result";
        item.innerHTML =
          "<strong>" + esc(courseDisplayTitle(course)) + "</strong>" +
          "<small>" + ((course.domains || []).length ? esc(course.domains.join(" · ")) : "未歸類") + "</small>";
        bindLessonWarmup(item, course.id);
        item.onclick = () => { close(); openLesson(course.id, true); };
        results.appendChild(item);
      });

      if (!results.children.length) {
        results.innerHTML = '<div class="empty-state">沒有找到結果。</div>';
      }
    });
  }

  function setupControls() {
    let courseSearchFrame = 0;
    document.getElementById("theme-toggle").onclick = event => {
      const button = event.currentTarget;
      const current = document.documentElement.dataset.theme;
      const next = current === "dark" ? "light" : "dark";
      if (window.CourseFX && typeof window.CourseFX.themeReveal === "function") {
        window.CourseFX.themeReveal(button, () => setTheme(next), event);
      } else {
        setTheme(next);
      }
    };
    document.getElementById("lesson-close").onclick = () => closeLesson(true);
    document.getElementById("lesson-mark").onclick = toggleLessonComplete;

    document.getElementById("course-search").addEventListener("input", e => {
      state.courseSearch = e.target.value;
      cancelAnimationFrame(courseSearchFrame);
      courseSearchFrame = requestAnimationFrame(renderCourses);
    });
    document.getElementById("course-domain").addEventListener("change", e => {
      state.courseDomain = e.target.value;
      renderCourses();
    });
    document.getElementById("course-level").addEventListener("change", e => {
      state.courseLevel = e.target.value;
      renderCourses();
    });

  }

  function bootstrap() {
    setTheme(state.theme);
    setupControls();
    setupSearch();
    let routeFrame = 0;
    const scheduleRouter = () => {
      cancelAnimationFrame(routeFrame);
      routeFrame = requestAnimationFrame(() => {
        routeFrame = 0;
        router();
      });
    };
    window.addEventListener("hashchange", scheduleRouter);
    window.addEventListener("popstate", scheduleRouter);
    router();

    let refreshInFlight = false;
    const refreshCatalog = async () => {
      if (refreshInFlight) return;
      refreshInFlight = true;
      const changed = await loadLiveCatalog();
      refreshInFlight = false;
      lastCatalogRefresh = Date.now();
      if (!changed) return;
      showView(state.baseView, true);
      const activeCourse = state.activeTopic?.course;
      const liveCourse = activeCourse && notionCourseMap.get(activeCourse.id);
      if (activeCourse?.isPlaceholder && liveCourse && !liveCourse.isPlaceholder) {
        openLesson(liveCourse.id, false);
      }
    };

    refreshCatalog();

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      if (Date.now() - lastCatalogRefresh < CATALOG_REFRESH_TTL) return;
      refreshCatalog();
    });

    window.addEventListener("pageshow", event => {
      if (!event.persisted) return;
      refreshCatalog();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }
})();
