/** Shell banner for pending module requests a person must answer. */
import { Button } from '../components/index.ts'
import { overridable } from '../frontend/overridable.tsx'
import { ModuleRequestItem } from './ModuleRequestItem.tsx'
import { useModuleRequests } from './useModuleRequests.ts'

export const ModuleRequestBanner = overridable('ModuleRequestBanner', function ModuleRequestBanner() {
  const requests = useModuleRequests()
  if (!requests.requests.length) return null
  const { expanded, hidden, listId } = requests

  return (
    <section className="request-banners" aria-label="待回答的模块请求">
      {/* Expanded, the list scrolls inside a bounded height; the focus stop lets a keyboard scroll it. */}
      <div id={listId} className={`request-banners-list${expanded ? ' is-expanded' : ''}`} tabIndex={expanded ? 0 : undefined}>
        {requests.shown.map(request => <ModuleRequestItem key={request.id} {...requests.item(request)} />)}
      </div>
      {hidden > 0 && (
        <Button
          variant="plain"
          className="request-banners-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={requests.toggleExpanded}
        >
          {expanded ? '收起' : `还有 ${hidden} 条待回答`}
        </Button>
      )}
    </section>
  )
})
