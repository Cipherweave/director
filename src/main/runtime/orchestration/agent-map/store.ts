import {generateId} from '../db/generated-id'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {OrchestrationDb} from '../db/orchestration-db'
import type {MapArea,MapCheck} from '../../../../shared/agent-map/types'
import type {Change} from '../../../../shared/agent-map/params'
import {isOrcaSessionId} from '../../../../shared/agent-session/identity/orca-session-address'
import {roleBrief} from '../../../../shared/agent-map/roles'

export const mapSchema=`
CREATE TABLE IF NOT EXISTS agent_boards (
 run TEXT PRIMARY KEY, session TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL,
 agent TEXT NOT NULL, model TEXT NOT NULL, started INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_areas (
 id TEXT PRIMARY KEY, run TEXT NOT NULL, name TEXT NOT NULL, manager TEXT UNIQUE,
 UNIQUE(run,name COLLATE NOCASE)
);
CREATE TABLE IF NOT EXISTS agent_checks (
 id TEXT PRIMARY KEY, area TEXT NOT NULL, title TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',
 assignee TEXT,revision INTEGER NOT NULL DEFAULT 0, UNIQUE(area,title)
);
CREATE TRIGGER IF NOT EXISTS agent_board_cleanup AFTER DELETE ON runs BEGIN
 DELETE FROM agent_checks WHERE area IN (SELECT id FROM agent_areas WHERE run=OLD.id);
 DELETE FROM agent_areas WHERE run=OLD.id;
 DELETE FROM agent_boards WHERE run=OLD.id;
END;`

const meta=z.object({run:z.string(),session:z.string(),workspace:z.string(),agent:z.string(),model:z.string(),started:z.number()})
export function getBoard(db:OrchestrationDb,run:string){
 return meta.parse(db.db.prepare('SELECT * FROM agent_boards WHERE run=?').get(run))
}
export function startBoard(db:OrchestrationDb,input:{session:string;goal:string;workspace:string;agent:string;model:string}){
 const {session,goal,workspace,agent,model}=input
 if(!isOrcaSessionId(session))throw new Error('Invalid Director session')
 const found=db.db.prepare('SELECT * FROM agent_boards WHERE session=?').get(session)
 if(found)return meta.parse(found).run
 const run=generateId('run')
 db.db.exec('BEGIN IMMEDIATE')
 try{
 db.insertRunRow(run,{objective:goal,coordinatorHandle:null,coordinatorPaneKey:null,coordinatorOrcaSessionId:session})
 db.db.prepare('INSERT INTO agent_boards VALUES (?,?,?,?,?,?)').run(run,session,workspace,agent,model,Date.now())
 db.db.exec('COMMIT')
 return run
 }catch(e){db.db.exec('ROLLBACK');throw e}
}
function areaId(db:OrchestrationDb,run:string,name:string){
 db.db.prepare('INSERT INTO agent_areas(id,run,name) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(randomUUID(),run,name)
 return z.object({id:z.string()}).parse(db.db.prepare('SELECT id FROM agent_areas WHERE run=? AND name=? COLLATE NOCASE').get(run,name)).id
}
export function mappedRun(db:OrchestrationDb,run:string){
 return Boolean(db.db.prepare('SELECT 1 FROM agent_boards WHERE run=?').get(run))
}
export function bindRole(db:OrchestrationDb,run:string,id:string,task:string,parent:string|null,prior?:string){
 const row=db.getTask(task)
 if(!row)return
 if(prior){
 db.db.prepare('UPDATE agent_areas SET manager=? WHERE run=? AND manager=?').run(id,run,prior)
 db.db.prepare('UPDATE agent_checks SET assignee=? WHERE assignee=? AND area IN (SELECT id FROM agent_areas WHERE run=?)').run(id,prior,run)
 }else if(!parent){
 const area=areaId(db,run,row.task_title?.trim()||row.display_name||task)
 const claimed=db.db.prepare('UPDATE agent_areas SET manager=? WHERE id=? AND manager IS NULL').run(id,area)
 if(!claimed.changes)throw new Error('This area already has a Manager. Reuse its dispatch.')
 }else if(!db.db.prepare('SELECT 1 FROM agent_areas WHERE run=? AND manager=?').get(run,parent)){
 throw new Error('Only a Manager can start a worker in this run.')
 }
 const prompt=roleBrief(!parent)
 if(!row.spec.startsWith(prompt))db.db.prepare('UPDATE tasks SET spec=? WHERE id=?').run(prompt+'\n\n'+row.spec,task)
}
const areaRow=z.object({id:z.string(),name:z.string(),manager:z.string().nullable()})
const itemRow=z.object({id:z.string(),area:z.string(),title:z.string(),state:z.enum(['open','doing','done']),assignee:z.string().nullable(),revision:z.number()})
export function areas(db:OrchestrationDb,run:string):MapArea[]{
 const all=areaRow.array().parse(db.db.prepare('SELECT a.id,coalesce(t.task_title,a.name) AS name,a.manager FROM agent_areas a LEFT JOIN dispatch_contexts d ON d.id=a.manager LEFT JOIN tasks t ON t.id=d.task_id WHERE a.run=? ORDER BY a.rowid').all(run))
 const items=itemRow.array().parse(db.db.prepare('SELECT c.* FROM agent_checks c JOIN agent_areas a ON c.area=a.id WHERE a.run=? ORDER BY c.rowid').all(run))
 const byArea=new Map<string,MapCheck[]>()
 for(const c of items){
 const list=byArea.get(c.area)??[]
 list.push({id:c.id,text:c.title,state:c.state,assignee:c.assignee??undefined,revision:c.revision})
 byArea.set(c.area,list)
 }
 return all.map(a=>({...a,manager:a.manager??undefined,checks:byArea.get(a.id)??[]}))
}
export function checklist(db:OrchestrationDb,run:string,actor:string|null,change:Change){
 getBoard(db,run)
 if(change.action==='list')return areas(db,run)
 db.db.exec('BEGIN IMMEDIATE')
 try{
 if(change.action==='add'){
 const id=areaId(db,run,change.area)
 const area=areas(db,run).find(a=>a.id===id)
 if(!area||actor&&actor!==area.manager)throw new Error('Only the Director or area Manager can add checks.')
 if(change.assign){
 const assignee=db.getDispatchContextById(change.assign)
 if(!area.manager||!assignee||assignee.run_id!==run||assignee.creator_dispatch_id!==area.manager)throw new Error('Choose a worker in this area.')
 }
 db.db.prepare('INSERT INTO agent_checks (id,area,title,assignee) VALUES (?,?,?,?) ON CONFLICT(area,title) DO NOTHING').run(randomUUID(),id,change.text,change.assign??null)
 }else{
 const area=areas(db,run).find(a=>a.checks.some(c=>c.id===change.id))
 const check=area?.checks.find(c=>c.id===change.id)
 if(!area||!check||actor&&actor!==area.manager&&actor!==check.assignee)throw new Error('Check unavailable for this agent.')
 const result=db.db.prepare('UPDATE agent_checks SET state=?, revision=revision+1 WHERE id=? AND revision=?').run(change.state,change.id,change.revision)
 if(!result.changes)throw new Error('This check changed. Review it and try again.')
 }
 db.db.exec('COMMIT')
 }catch(e){db.db.exec('ROLLBACK');throw e}
 return areas(db,run)
}
