import {createRecentFoodsPreviewRequests} from "./recentFoodsPreviewRequests";
type Reader = {read(cursor?: Cursor | null):Promise<{kind:"unavailable"} |
  {kind:"complete";foods:readonly {id:number;name:string}[];next:Cursor|null}>};
type Cursor = Readonly<{recentPage:symbol}>;
type View = ReturnType<typeof createRecentFoodsPreviewRequests>;
type Request = NonNullable<ReturnType<View["start"]>>;
type Scope = NonNullable<ReturnType<View["captureScope"]>>;

/** Inactive consumer. Bind a reader belonging to the authenticated caller;
 * identity scope is local isolation, not a substitute for authentication. */
export function createRecentCatalogConsumer() {
  const view=createRecentFoodsPreviewRequests();
  let source:Reader|null=null;
  let next:Cursor|null=null;
  let activeRequest:Request|null=null;
  function finish(token:Request, page:Awaited<ReturnType<Reader["read"]>>, prior:readonly {id:string;name:string}[], continuation:Cursor|null) {
    if (activeRequest !== token) return false;
    activeRequest=null;
    if(page.kind!=="complete") {
      if (view.settle(token,{kind:"error"})) next=continuation;
      return false;
    }
    const rowsById = new Map(prior.map(row => [row.id, row] as const));
    for (const row of page.foods) {
      const id = String(row.id);
      if (rowsById.has(id)) {
        if (view.settle(token, {kind:"error"})) next = null;
        return false;
      }
      rowsById.set(id, {id, name:row.name});
    }
    if (!view.settle(token,{kind:"success",foods:Array.from(rowsById.values())})) return false;
    next=page.next;
    return true;
  }
  async function launch(token:Request|null, cursor:Cursor|null, prior:readonly {id:string;name:string}[]) {
    if (!token || !source) return false;
    activeRequest=token;
    const captured=source;
    try {return finish(token,await captured.read(cursor),prior,cursor);}
    catch {return finish(token,{kind:"unavailable"},prior,cursor);}
  }
  return {
    mount(scope:string|null, reader:Reader|null) {
      if (scope===null || reader===null) {
        view.setScope(null); source=null; next=null; activeRequest=null;
        return;
      }
      // Replace generation even if labels match when the reader/session changes.
      if(reader!==source) view.setScope(null);
      const previous=view.captureScope();
      view.setScope(scope);
      if(previous!==view.captureScope()){ next=null; activeRequest=null; }
      source=reader;
    },
    refresh() {
      next=null;
      return launch(view.start(),null,[]);
    },
    more() {
      const state=view.read();
      if(activeRequest || next===null || state.kind!=="ready") return Promise.resolve(false);
      return launch(view.start(),next,state.foods);
    },
    captureScope: view.captureScope,
    /** A committed write invalidates the cursor for this reader only. */
    afterConfirmedSave(scope:Scope) {
      if (scope !== view.captureScope()) return Promise.resolve(false);
      next=null;
      return launch(view.start(),null,[]);
    },
    afterConfirmedRemoval(scope:Scope, id:number) {
      const token=view.afterConfirmedRemoval(scope,String(id));
      if (!token) return Promise.resolve(false);
      next=null;
      return launch(token,null,[]);
    },
    read() { return {state:view.read(),hasMore:next!==null,loading:activeRequest!==null}; },
  };
}
