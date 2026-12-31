const STATUS_LABELS = {
  pending: 'Pending',
  queued: 'Queued',
  discovering: 'Discovering Pages',
  crawling: 'Crawling Pages',
  extracting: 'Extracting',
  extracting_structured: 'Extracting Data',
  processing: 'Processing',
  generating_embeddings: 'Generating Embeddings',
  ready: 'Ready',
  completed: 'Ready',
  partial_completed: 'Partial Ready',
  interrupted: 'Interrupted',
  failed: 'Failed',
};

const STATUS_CLASSES = {
  pending: 'pending',
  queued: 'pending',
  discovering: 'processing',
  crawling: 'processing',
  extracting: 'processing',
  extracting_structured: 'processing',
  processing: 'processing',
  generating_embeddings: 'processing',
  ready: 'completed',
  completed: 'completed',
  partial_completed: 'pending',
  interrupted: 'pending',
  failed: 'failed',
};

export const getWebsiteDisplayStatus = (website) => {
  if (!website) return 'pending';
  return website.processingStage || website.status || 'pending';
};

export const isWebsiteActive = (website) => {
  const stage = getWebsiteDisplayStatus(website);
  return (
    stage === 'queued' ||
    stage === 'discovering' ||
    stage === 'crawling' ||
    stage === 'extracting' ||
    stage === 'extracting_structured' ||
    stage === 'processing' ||
    stage === 'generating_embeddings'
  );
};

export const StatusBadge = ({ status }) => {
  const normalized = String(status || 'pending').toLowerCase();
  const label = STATUS_LABELS[normalized] || normalized;
  const cls = STATUS_CLASSES[normalized] || 'pending';

  return (
    <span className={`badge badge-${cls}`}>
      <span className="badge-dot" aria-hidden="true" />
      {label}
    </span>
  );
};

export default StatusBadge;
