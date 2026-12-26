import { readFileSync } from 'node:fs'

const seed = JSON.parse(readFileSync(new URL('./catalog-seed.json', import.meta.url), 'utf8'))
export const TOPICS_ID = '25992ab76d4081329392cc84f2b0a8c4'
export const DOMAINS_ID = '25992ab76d4081d89f14d4f38b014700'
export const TOPICS_SOURCE = '25992ab7-6d40-8186-9d66-000b1736fac5'
export const DOMAINS_SOURCE = '25992ab7-6d40-81cb-8510-000b05655b16'
const DOMAIN_SEED = {
  '2f392ab76d408005ac26fa013d0ec233': '00 Fundamentals',
  '3e892ab76d408186be53cd6f66e475fa': '01 Complete Search & Simulation',
  '2e392ab76d4080e782bbd683894d56a5': '02 STL & Basic Data Structures',
  '2e392ab76d40808d8bbae2411b4140d7': '03 Sorting & Searching',
  '3e892ab76d40815eaf5cc14420825e90': '04 Prefix Sums',
  '2e392ab76d4080b8aa72c16a5887157c': '05 Greedy',
  '2e992ab76d408003a311e8c299233c46': '06 Graphs',
  '33092ab76d4080f38226fef0fc47c441': '07 Trees',
  '2e992ab76d4080ee837bed42be05751c': '08 Dynamic Programming',
  '33092ab76d4080779240d770585a2832': '09 Data Structures & Range Queries',
  '33092ab76d4080a3b9bdefec703c0f73': '10 Math',
  '33092ab76d4080b4bf00f3f385919105': '11 Geometry',
  '33092ab76d4080478d0fcd4c83b85c35': '12 Strings'
}
export const compact = value => String(value || '').replace(/-/g, '').toLowerCase()
export const isId = value => /^[a-f0-9]{32}$/.test(compact(value))
const uuid = id => compact(id).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
const sortTitles = (a,b) => a.title.localeCompare(b.title, 'en', { numeric: true })
const sortDomains = (a,b) => a.localeCompare(b, 'en', { numeric: true })
const allowedType = type => type === 'lecture' || type === 'assignment'
const topicUrl = id => 'https://app.notion.com/p/' + compact(id)
let clientPromise
async function publicClient() {
  if (!clientPromise) clientPromise = import('notion-client').then(({ NotionAPI }) => new NotionAPI({
    apiBaseUrl: 'https://app.notion.com/api/v3',
    ofetchOptions: { timeout: 8000, retry: 0 },
    kyOptions: { hooks: { beforeRequest: [request => {
      const url = request.url
      if (url.includes('/syncRecordValues') && !url.includes('/syncRecordValuesMain')) {
        return new Request(url.replace('/syncRecordValues', '/syncRecordValuesMain'), request)
      }
      return request
    }] } }
  }))
  return clientPromise
}

function unwrap(value) {
  for (let i = 0; i < 5 && value && !value.id && !value.schema && value.value; i++) value = value.value
  return value && (value.id || value.schema) ? value : null
}
export function findBlock(map, id) {
  return unwrap(map?.block?.[uuid(id)] || map?.block?.[compact(id)])
    || Object.values(map?.block || {}).map(unwrap).find(b => compact(b?.id) === compact(id))
    || null
}
const text = val => Array.isArray(val) ? val.map(part => Array.isArray(part) ? String(part[0] ?? '') : String(part ?? '')).join('') : String(val ?? '')
const read = (b, schema, name) => {
  const key = Object.keys(schema || {}).find(k => String(schema[k]?.name).toLowerCase() === name.toLowerCase())
  return key ? b?.properties?.[key] : undefined
}
const readText = (b,s,n) => text(read(b,s,n)).trim()
const readNum = (b,s,n) => {
  const raw = readText(b,s,n)
  return raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null
}
function relations(value, out = new Set()) {
  if (Array.isArray(value)) {
    if (value[0] === 'p' && isId(value[1])) out.add(compact(value[1]))
    value.forEach(v => relations(v, out))
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(v => relations(v, out))
  }
  return [...out]
}
function collectIds(value, out) {
  if (Array.isArray(value)) {
    value.forEach(v => isId(v) && typeof v === 'string' ? out.add(compact(v)) : collectIds(v,out))
  } else if (value && typeof value === 'object') {
    for (const [k,v] of Object.entries(value)) {
      if (k === 'blockIds' || k === 'page_sort' || (v && typeof v === 'object')) collectIds(v,out)
    }
  }
}
function mergeMap(target, incoming) {
  for (const key of ['block','collection','collection_view','notion_user']) {
    target[key] = { ...(target[key] || {}), ...(incoming?.[key] || {}) }
  }
}
function collectionSchema(map, source) {
  const entry = map?.collection?.[uuid(source)] || map?.collection?.[compact(source)]
  return unwrap(entry)?.schema || {}
}
const rowOf = (block, source) => block?.type === 'page' && block.alive !== false && !block.is_template
  && compact(block.parent_id) === compact(source) && block.parent_table === 'collection'
function note(errors, label, error) {
  const status = error?.statusCode || error?.status || error?.response?.status
  const message = status ? 'HTTP ' + status : String(error?.message || error || 'unknown').slice(0,180)
  errors.push(label + ': ' + message)
  console.warn('[Coding Course]', label, message)
}
async function pool(values, concurrency, fn) {
  let index = 0
  await Promise.all(Array.from({length: Math.min(values.length, concurrency)}, async () => {
    while (index < values.length) {
      const i = index++
      await fn(values[i])
    }
  }))
}

async function publicDatabase(client, pageId, source, seedIds, errors) {
  let map = {block:{},collection:{},collection_view:{}}
  const ids = new Set(seedIds)
  try {
    const fetched = await client.getPage(pageId, { fetchCollections: false, fetchMissingBlocks: false, signFileUrls: false })
    mergeMap(map, fetched)
    collectIds(fetched.collection_query, ids)
    // Only query views owned by the actual database. Using relation/linked views
    // from other pages produced many 403s in the old backend.
    const db = findBlock(map,pageId)
    const views = compact(db?.collection_id || db?.format?.collection_pointer?.id) === compact(source)
      ? (db.view_ids || []) : []
    await pool([...new Set(views)], 3, async viewId => {
      try {
        const data = await client.getCollectionData(uuid(source), uuid(viewId), undefined, {
          limit: 999, loadContentCover: false, spaceId: db.space_id
        })
        collectIds(data?.result, ids)
        mergeMap(map,data?.recordMap)
      } catch (err) { note(errors, 'view ' + compact(viewId), err) }
    })
  } catch (err) { note(errors,'database ' + compact(pageId),err) }

  for (const b of Object.values(map.block).map(unwrap)) if (rowOf(b,source)) ids.add(compact(b.id))
  // Refresh all known rows; absence from a filtered view isn't a deletion.
  const missing = [...ids].filter(id => !rowOf(findBlock(map,id),source))
  const chunks = Array.from({length: Math.ceil(missing.length / 25)}, (_, i) => missing.slice(i*25,i*25+25))
  await pool(chunks, 3, async chunk => {
    try {
      const response = await client.getBlocks(chunk.map(uuid))
      mergeMap(map,response?.recordMap)
    } catch (err) { note(errors,'row batch',err) }
  })
  return {map, schema:collectionSchema(map,source), rows:Object.values(map.block).map(unwrap).filter(b=>rowOf(b,source))}
}
export async function publicCatalog(client, base = seed) {
  const errors = []
  const domainData = await publicDatabase(client, DOMAINS_ID, DOMAINS_SOURCE, Object.keys(DOMAIN_SEED), errors)
  const domainNames = new Map(Object.entries(DOMAIN_SEED))
  const archived = new Set()
  const topicIds = new Set(base.items.map(i=>i.id))
  for (const b of domainData.rows) {
    const name = readText(b, domainData.schema, 'Name')
    if (name) domainNames.set(compact(b.id),name)
    if (readText(b, domainData.schema, 'Status').toLowerCase() === 'archived') archived.add(compact(b.id))
    relations(read(b,domainData.schema,'Topics/Assignments')).forEach(id=>topicIds.add(id))
  }
  const topics = await publicDatabase(client, TOPICS_ID, TOPICS_SOURCE, [...topicIds], errors)
  const items = new Map(base.items.map(i=>[i.id,{...i, stale:true}]))
  let verifiedCount = 0
  for (const b of topics.rows) {
    const id = compact(b.id), previous = items.get(id)
    const title = readText(b,topics.schema,'lecture'), type = readText(b,topics.schema,'type').toLowerCase()
    if (!title || !allowedType(type)) continue
    const domainIds = relations(read(b,topics.schema,'domain'))
    const names = domainIds.map(x=>domainNames.get(x)).filter(Boolean)
    items.set(id,{
      id,title,type,domains:names,details:readText(b,topics.schema,'details'),
      difficulty:readNum(b,topics.schema,'難度'),
      status:readText(b,topics.schema,'Status') || 'not started',
      mastery:readText(b,topics.schema,'mastery') || '還沒上',
      // A database row can omit its content; do not turn that into an empty lesson.
      hasContent:Array.isArray(b.content) ? b.content.length > 0 : previous?.hasContent ?? null,
      notionUrl:topicUrl(id),stale:false
    })
    verifiedCount++
  }
  const domains = [...new Set([...domainNames].filter(([id,name])=>!archived.has(id)&&/^\d{2}\s/.test(name)).map(([,name])=>name))].sort(sortDomains)
  return { generatedAt:new Date().toISOString(),source:'notion-public',complete:false,
    verifiedCount, warnings:errors.length ? errors : ['Public Notion views cannot guarantee complete database enumeration.'],
    domains,items:[...items.values()].sort(sortTitles) }
}

// Official Notion data source query is optional; its server-only token must be
// limited to the two course databases intended for this public website.
async function notionRequest(path, token, fetcher, body, version = '2025-09-03') {
  const response = await fetcher('https://api.notion.com/v1' + path, {
    method:body ? 'POST' : 'GET',
    headers:{ Authorization:'Bearer '+token,'Notion-Version':version,'Content-Type':'application/json' },
    ...(body ? {body: JSON.stringify(body)} : {}),
    signal:AbortSignal.timeout(12000)
  })
  if (!response.ok) throw new Error('Notion official API HTTP '+response.status)
  return response.json()
}
export async function queryAll(source, token, fetcher = fetch) {
  const rows = [], seen = new Set()
  let cursor
  do {
    const result = await notionRequest('/data_sources/'+source+'/query',token,fetcher,{page_size:100,...(cursor?{start_cursor:cursor}:{})})
    if (!Array.isArray(result.results)||result.request_status?.type==='incomplete') throw new Error('Incomplete Notion result')
    rows.push(...result.results)
    if (!result.has_more) break
    cursor = result.next_cursor
    if (!cursor || seen.has(cursor)) throw new Error('Invalid Notion pagination cursor')
    seen.add(cursor)
  } while(true)
  return rows
}
const rich = arr => (arr || []).map(x=>x.plain_text ?? x.text?.content ?? '').join('')
export function officialCatalogFromRows(topics, domains) {
  const names = new Map(domains.filter(p=>!p.archived&&!p.in_trash).map(p=>[compact(p.id),rich(p.properties?.Name?.title)]))
  const domainOrder = domains.filter(p=>!p.archived&&!p.in_trash&&p.properties?.Status?.status?.name!=='Archived')
    .map(p=>names.get(compact(p.id))).filter(n=>/^\d{2}\s/.test(n)).sort(sortDomains)
  const items = topics.flatMap(p=>{
    const prop=p.properties||{}, type=prop.type?.select?.name, title=rich(prop.lecture?.title).trim()
    if(p.archived||p.in_trash||!isId(p.id)||!allowedType(type)||!title)return []
    const id=compact(p.id)
    return [{id,title,type,domains:(prop.domain?.relation||[]).map(x=>names.get(compact(x.id))).filter(Boolean),
      details:rich(prop.details?.rich_text),difficulty:prop['難度']?.number??null,
      status:prop.Status?.status?.name || 'not started',mastery:prop.mastery?.status?.name || '還沒上',
      hasContent:null,notionUrl:topicUrl(id),stale:false}]
  }).sort(sortTitles)
  return {generatedAt:new Date().toISOString(),source:'notion-official',complete:true,verifiedCount:items.length,warnings:[],domains:domainOrder,items}
}
let catalogCache, catalogPromise
export async function getCatalog({force=false}={}) {
  if(!force&&catalogCache&&Date.now()-catalogCache.at<60_000)return catalogCache.value
  if(catalogPromise)return catalogPromise
  catalogPromise=(async()=>{
    const token=process.env.CODING_COURSE_NOTION_TOKEN
    if(token){
      try{
        const [topics,domains]=await Promise.all([queryAll(TOPICS_SOURCE,token),queryAll(DOMAINS_SOURCE,token)])
        const result=officialCatalogFromRows(topics,domains)
        if(!result.items.length)throw new Error('No course rows returned; check access')
        catalogCache={at:Date.now(),value:result}
        return result
      }catch(err){console.warn('[Coding Course] official catalog failed:',err.message)}
    }
    const base=catalogCache?.value||seed
    try{
      const result=await publicCatalog(await publicClient(),base)
      if(token)result.warnings.unshift('Official Notion query failed; check integration access.')
      catalogCache={at:Date.now(),value:result}
      return result
    }catch(err){
      console.error('[Coding Course] public catalog failed:',err.message)
      return {...base,source:'snapshot',complete:false,verifiedCount:0,warnings:['Live Notion unavailable. Showing existing snapshot.'],items:base.items.map(i=>({...i,stale:true}))}
    }
  })()
  try{return await catalogPromise}finally{catalogPromise=null}
}

export function isCourseTarget(map,id,allowed) {
  let cur=compact(id)
  const visited=new Set()
  for(let depth=0;isId(cur)&&depth<30;depth++){
    if(allowed.has(cur))return true
    if(visited.has(cur))return false
    visited.add(cur)
    const block=findBlock(map,cur)
    if(!block||block.parent_table!=='block')return false
    cur=compact(block.parent_id)
  }
  return false
}
function normalizeRecordMap(map) {
  const result={...map}
  for (const key of ['block','collection','collection_view','notion_user']) {
    result[key]={}
    for(const [id,entry] of Object.entries(map[key]||{})){
      const value=unwrap(entry)
      if(!value)continue
      if(key==='block'){
        delete value.crdt_data
        delete value.crdt_format_version
        const language=value.properties?.language?.[0]
        if(value.type==='code'&&language?.[0]==='C++')language[0]='cpp'
      }
      result[key][id]={value}
    }
  }
  return result
}
export function snapshotCatalog(){return structuredClone(seed)}
async function getPublicPage(id) {
  const client=await publicClient()
  const raw=await client.getPage(id)
  const block=findBlock(raw,id)
  if(!block||block.alive===false)return null
  // Only known course pages and their descendants are served, never arbitrary Notion pages.
  const known=new Set((catalogCache?.value||seed).items.map(i=>i.id))
  if(!isCourseTarget(raw,id,known)){
    const current=await getCatalog()
    if(!isCourseTarget(raw,id,new Set(current.items.map(i=>i.id))))return null
  }
  const item=(catalogCache?.value||seed).items.find(i=>i.id===compact(id))
  return {id:compact(id),title:item?.title||text(block.properties?.title),
    hasContent:block.type==='page'?Boolean(block.content?.length):true,
    blockMap:normalizeRecordMap(raw)}
}

export async function getPage(id) {
  let publicError
  try {
    const page = await getPublicPage(id)
    if (page) return page
  } catch (error) {
    publicError = error
  }
  const token = process.env.CODING_COURSE_NOTION_TOKEN
  if (token) {
    const catalog = await getCatalog()
    const item = catalog.complete && catalog.source === 'notion-official'
      ? catalog.items.find(x => x.id === compact(id)) : null
    if (item) {
      // Do not use the integration to access arbitrary supplied page IDs.
      const data = await notionRequest('/pages/' + uuid(id) + '/markdown', token, fetch, undefined, '2026-12-01')
      if (typeof data.markdown !== 'string') throw new Error('Invalid Notion markdown response')
      return {id:compact(id),title:item.title,hasContent:!!data.markdown.trim(),markdown:data.markdown,
        truncated:!!data.truncated || !!data.unknown_block_ids?.length,source:'notion-official'}
    }
  }
  if (publicError) {
    const status = publicError.statusCode || publicError.status || publicError.response?.status
    if (status === 404 || status === 403) return null
    throw publicError
  }
  return null
}
