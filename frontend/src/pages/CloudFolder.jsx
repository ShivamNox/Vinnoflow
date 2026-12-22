import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import Layout from '../components/Layout.jsx';

// ── Helpers ───────────────────────────────────────────────────────────────────
function fmtSize(b) {
  if (!b) return '';
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
  return (b / 1073741824).toFixed(2) + ' GB';
}
function ext(name) { return (name || '').toLowerCase().split('.').pop(); }
function fileIcon(name) {
  const extension = ext(name);
  if (isVideo(name)) return { icon: 'fa-film', cls: '' };
  if (isAudio(name)) return { icon: 'fa-music', cls: '' };
  if (isImage(name)) return { icon: 'fa-image', cls: '' };
  if (isPdf(name)) return { icon: 'fa-file-pdf', cls: '' };
  if (['doc','docx','odt'].includes(extension)) return { icon: 'fa-file-word', cls: '' };
  if (['ppt','pptx','odp'].includes(extension)) return { icon: 'fa-file-powerpoint', cls: '' };
  if (['zip','tar','gz','rar','7z'].includes(extension)) return { icon: 'fa-file-zipper', cls: '' };
  if (['md','markdown','txt','csv','json','xml','yaml','yml','log','ini','conf','toml'].includes(extension)) return { icon: 'fa-file-lines', cls: '' };
  return { icon: 'fa-file', cls: '' };
}
function isVideo(name) { return ['mp4','m4v','mkv','mov','avi','webm','ogv','mpeg','mpg','3gp','wmv','flv','ts','mts','m2ts'].includes(ext(name)); }
function isAudio(name) { return ['mp3','m4a','ogg','wav','aac','flac','opus','oga','amr','wma'].includes(ext(name)); }
function isImage(name) { return ['jpg','jpeg','png','gif','webp','bmp','avif','apng','svg','ico','tif','tiff','heic','heif','jxl'].includes(ext(name)); }
function isPdf(name)   { return ext(name) === 'pdf'; }
function previewKind(name) {
  const extension = ext(name);
  if (isVideo(name)) return 'video';
  if (isImage(name)) return 'image';
  if (isAudio(name)) return 'audio';
  if (isPdf(name)) return 'pdf';
  if (['md','markdown'].includes(extension)) return 'markdown';
  if (extension === 'docx') return 'docx';
  if (extension === 'pptx') return 'pptx';
  if (['txt','text','csv','tsv','json','xml','yaml','yml','log','ini','conf','toml','html','htm','css','js','jsx','ts','tsx','py','java','c','cpp','h','hpp','rs','go','sh','ps1','sql'].includes(extension)) return 'text';
  return 'unsupported';
}
function fileTypeLabel(name) {
  if (isVideo(name)) return 'Video';
  if (isAudio(name)) return 'Audio';
  if (isImage(name)) return 'Image';
  if (isPdf(name)) return 'PDF';
  return name?.includes('.') ? ext(name).toUpperCase() : 'File';
}
const MAX_FILES_PER_UPLOAD = 20;

function Modal({ open, onClose, title, children, wide, className = '', overlayClassName = '' }) {
  if (!open) return null;
  return (
    <div className={`mo open ${overlayClassName}`} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className={`md ${className}`} style={ wide ? { maxWidth:900, width:'95vw', maxHeight:'90vh' } : {}}>
        {title && <div className="mdt">{title}</div>}
        <button className="mdc" onClick={onClose}><i className="fas fa-times" /></button>
        {children}
      </div>
    </div>
  );
}

function ChatAvatar({ chat, className = '' }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={className} style={{
      width:42, height:42, borderRadius:'50%', overflow:'hidden', flexShrink:0,
      background:'var(--pri-lo)', display:'flex', alignItems:'center', justifyContent:'center',
      color:'var(--pri-h)', fontSize:16,
    }}>
      {chat.photoUrl && !failed
        ? <img src={chat.photoUrl} alt="" loading="lazy" onError={() => setFailed(true)} style={{ width:'100%', height:'100%', objectFit:'cover' }} />
        : <i className="fas fa-user" />}
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────
export default function CloudFolder() {
  const params   = useParams();
  const navigate = useNavigate();
  const folderPath = params['*'] || '';      // "FolderA/SubB"
  const pathSegs   = folderPath.split('/').filter(Boolean);

  const [data,    setData]    = useState(null);   // { folder, subfolders, files, breadcrumb, allFolders }
  const [loading, setLoading] = useState(true);
  const [filesLoading, setFilesLoading] = useState(false);
  const [error,   setError]   = useState('');
  const [busy,    setBusy]    = useState(false);
  const [filePage, setFilePage] = useState(1);
  const [fileView, setFileView] = useState('grid');

  // Modals
  const [showUpload,       setShowUpload]       = useState(false);
  const [showNewSub,       setShowNewSub]       = useState(false);
  const [showRenameFolder, setShowRenameFolder] = useState(false);
  const [showDeleteFolder, setShowDeleteFolder] = useState(false);
  const [showRenameFile,   setShowRenameFile]   = useState(false);
  const [showMoveFile,     setShowMoveFile]     = useState(false);
  const [showDeleteFile,   setShowDeleteFile]   = useState(false);
  const [showImport,       setShowImport]       = useState(false);
  const [showShareModal,   setShowShareModal]   = useState(false);

  // Selected items
  const [selFolder, setSelFolder] = useState(null);
  const [selFile,   setSelFile]   = useState(null);
  const [previewFile, setPreviewFile] = useState(null);
  const [openMenu,  setOpenMenu]  = useState(null);

  // New subfolder
  const [subName,   setSubName]   = useState('');
  const [sourceChats, setSourceChats] = useState([]);
  const [sourceMessages, setSourceMessages] = useState([]);
  const [selectedChat, setSelectedChat] = useState('');
  const [selectedMessageIds, setSelectedMessageIds] = useState([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [loadingMoreChats, setLoadingMoreChats] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [loadingMoreMessages, setLoadingMoreMessages] = useState(false);
  const [hasMoreChats, setHasMoreChats] = useState(false);
  const [nextChatCursor, setNextChatCursor] = useState('');
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextMessageOffset, setNextMessageOffset] = useState(0);
  const [importBatchActive, setImportBatchActive] = useState(false);
  const [importProgress, setImportProgress] = useState({});
  const [renameVal, setRenameVal] = useState('');
  const [moveFolder, setMoveFolder] = useState('');
  const [modalMsg,  setModalMsg]  = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState('');
  const [shareNotice, setShareNotice] = useState('');

  // Upload — dual-phase progress, now across a batch of files
  const [uploadActive,   setUploadActive]   = useState(false);
  const [uploadDone,     setUploadDone]     = useState(false);
  const [uploadError,    setUploadError]    = useState('');
  const [uploadSelection, setUploadSelection] = useState([]);
  const [uploadSelectionError, setUploadSelectionError] = useState('');
  const [uploadFileName, setUploadFileName] = useState('');
  const [srvPct,         setSrvPct]         = useState(0);   // browser → server % (whole batch)
  const [srvDone,        setSrvDone]        = useState(false);
  const [tgPct,          setTgPct]          = useState(0);   // server → Telegram % (current file)
  const [tgLabel,        setTgLabel]        = useState('');  // "X MB / Y MB"
  const [tgStarted,      setTgStarted]      = useState(false);
  const [batchFiles,     setBatchFiles]     = useState([]);  // [{ name, status: 'pending'|'active'|'done'|'error' }]
  const [batchIndex,     setBatchIndex]     = useState(0);
  const [batchTotal,     setBatchTotal]     = useState(0);
  const fileInput = useRef(null);
  const folderInput = useRef(null);

  const menuRef  = useRef(null);
  const fabTimer = useRef(null);
  const loadedFolderPath = useRef('');

  const openUploadModal = () => {
    setUploadActive(false); setUploadDone(false); setUploadError('');
    setUploadSelection([]); setUploadSelectionError('');
    setSrvPct(0); setSrvDone(false); setTgPct(0); setTgLabel(''); setTgStarted(false);
    setUploadFileName(''); setBatchFiles([]); setBatchIndex(0); setBatchTotal(0);
    if (fileInput.current) fileInput.current.value = '';
    if (folderInput.current) folderInput.current.value = '';
    setShowUpload(true);
  };

  const addUploadSelection = (event, isFolderSelection = false) => {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    if (!files.length) return;
    if (isFolderSelection && files.some(file => !file.webkitRelativePath)) {
      setUploadSelectionError('This browser did not provide folder paths. Try a browser that supports folder uploads.');
      return;
    }

    setUploadSelectionError('');
    setUploadSelection(current => [
      ...current,
      ...files.map(file => ({
        file,
        relativePath: isFolderSelection ? file.webkitRelativePath : '',
      })),
    ]);
  };

  const fetchFolder = useCallback(async (page = 1) => {
    const isInitialLoad = loadedFolderPath.current !== folderPath;
    if (isInitialLoad) setLoading(true);
    else setFilesLoading(true);
    setError('');
    try {
      const res  = await fetch(`/api/cloud/folder-data/${folderPath}?page=${page}`, { credentials: 'include' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || 'Failed to load folder');
      setData(json);
      setFilePage(json.page || page);
      loadedFolderPath.current = folderPath;
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setFilesLoading(false);
    }
  }, [folderPath]);

  useEffect(() => {
    setFilePage(1);
    fetchFolder(1);
  }, [fetchFolder]);

  const changeFilePage = (page) => {
    if (filesLoading || page < 1 || page > (data?.totalPages || 1)) return;
    setFilePage(page);
    fetchFolder(page);
  };

  useEffect(() => {
    const close = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setOpenMenu(null);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  // Auto-dismiss FAB 3 s after upload finishes or errors
  useEffect(() => {
    if ((uploadDone || uploadError) && !showUpload) {
      clearTimeout(fabTimer.current);
      fabTimer.current = setTimeout(() => setUploadActive(false), 3000);
    }
    return () => clearTimeout(fabTimer.current);
  }, [uploadDone, uploadError, showUpload]);

  // ── API helpers ──────────────────────────────────────────────────────────────
  const post = async (url, body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    return res.json();
  };

  // ── Folder ops ───────────────────────────────────────────────────────────────
  const handleCreateSubfolder = async (e) => {
    e.preventDefault();
    if (!subName.trim()) return;
    setModalMsg(''); setBusy(true);
    const res = await post('/cloud/folder', {
      name: subName.trim(),
      parentId: data?.folder?.folderId,
    });
    setBusy(false);
    if (res.ok) { setShowNewSub(false); setSubName(''); fetchFolder(filePage); }
    else { setModalMsg(res.error || 'Failed'); }
  };

  const loadSourceChats = async (cursor = '', append = false) => {
    if (append) setLoadingMoreChats(true);
    else setChatsLoading(true);
    try {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const response = await fetch(`/api/cloud/source-chats${query}`, { credentials: 'include' });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Could not load Telegram chats.');
      setSourceChats(current => append ? [...current, ...(result.chats || [])] : (result.chats || []));
      setHasMoreChats(Boolean(result.hasMore));
      setNextChatCursor(result.nextCursor || '');
    } catch (error) {
      setModalMsg(error.message);
    } finally {
      setChatsLoading(false);
      setLoadingMoreChats(false);
    }
  };

  const openImport = async () => {
    setShowImport(true);
    setModalMsg('');
    setSelectedChat('');
    setSelectedMessageIds([]);
    setImportProgress({});
    setSourceChats([]);
    setSourceMessages([]);
    setHasMoreMessages(false);
    setNextMessageOffset(0);
    setHasMoreChats(false);
    setNextChatCursor('');
    await loadSourceChats();
  };

  const loadSourceMessages = async (peerId, offsetId = 0, append = false) => {
    if (append) setLoadingMoreMessages(true);
    else setMessagesLoading(true);
    try {
      const folderId = encodeURIComponent(data?.folder?.folderId || '');
      const query = new URLSearchParams({ folderId });
      if (offsetId) query.set('offsetId', String(offsetId));
      const response = await fetch(
        `/api/cloud/source-chats/${encodeURIComponent(peerId)}/messages?${query.toString()}`,
        { credentials: 'include' },
      );
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Could not load chat files.');
      setSourceMessages(current => append ? [...current, ...(result.messages || [])] : (result.messages || []));
      setHasMoreMessages(Boolean(result.hasMore));
      setNextMessageOffset(result.nextOffsetId || 0);
    } catch (error) {
      setModalMsg(error.message);
    } finally {
      setMessagesLoading(false);
      setLoadingMoreMessages(false);
    }
  };

  const selectSourceChat = async (peerId) => {
    setSelectedChat(peerId);
    setSourceMessages([]);
    setSelectedMessageIds([]);
    setImportProgress({});
    setModalMsg('');
    setHasMoreMessages(false);
    setNextMessageOffset(0);
    if (!peerId) return;
    await loadSourceMessages(peerId);
  };

  const loadMoreChatsOnScroll = (event) => {
    const element = event.currentTarget;
    if (
      hasMoreChats &&
      !chatsLoading &&
      !loadingMoreChats &&
      element.scrollHeight - element.scrollTop - element.clientHeight < 60
    ) loadSourceChats(nextChatCursor, true);
  };

  const loadMoreMessagesOnScroll = (event) => {
    const element = event.currentTarget;
    if (
      selectedChat &&
      hasMoreMessages &&
      !messagesLoading &&
      !loadingMoreMessages &&
      element.scrollHeight - element.scrollTop - element.clientHeight < 60
    ) loadSourceMessages(selectedChat, nextMessageOffset, true);
  };

  const toggleSourceMessage = (messageId) => {
    if (importBatchActive) return;
    if (selectedMessageIds.includes(messageId)) {
      setSelectedMessageIds(current => current.filter(id => id !== messageId));
      setModalMsg('');
      return;
    }
    if (selectedMessageIds.length >= 20) {
      setModalMsg('You can select up to 20 files at a time.');
      return;
    }
    setSelectedMessageIds(current => [...current, messageId]);
    setModalMsg('');
  };

  const handleImportMessages = async (requestedMessageIds = selectedMessageIds) => {
    if (!selectedChat || importBatchActive || !requestedMessageIds.length) return;
    const messageIds = [...new Set(requestedMessageIds.map(Number))];
    if (messageIds.length > 20) {
      setModalMsg('You can import up to 20 files at a time.');
      return;
    }

    setImportBatchActive(true);
    setImportProgress({});
    setModalMsg('');
    let importedAny = false;
    let batchCompleted = false;
    const importedIds = new Set();
    const processEvent = event => {
      const messageId = Number(event.messageId);
      if (event.phase === 'file_start') {
        setImportProgress(current => ({
          ...current,
          [messageId]: { status: 'active', mode: 'forward', downloadPercent: 0, uploadPercent: 0 },
        }));
      } else if (event.phase === 'file_mode') {
        setImportProgress(current => ({
          ...current,
          [messageId]: { ...current[messageId], mode: event.mode },
        }));
      } else if (event.phase === 'file_progress') {
        setImportProgress(current => ({
          ...current,
          [messageId]: {
            ...current[messageId],
            status: 'active',
            [event.stage === 'download' ? 'downloadPercent' : 'uploadPercent']: event.percent,
          },
        }));
      } else if (event.phase === 'file_complete') {
        importedAny = true;
        importedIds.add(messageId);
        setSourceMessages(current => current.map(message =>
          message.id === messageId ? { ...message, imported: true } : message
        ));
        setSelectedMessageIds(current => current.filter(id => id !== messageId));
        setImportProgress(current => ({
          ...current,
          [messageId]: { ...current[messageId], status: 'done' },
        }));
      } else if (event.phase === 'file_error') {
        setImportProgress(current => ({
          ...current,
          [messageId]: { ...current[messageId], status: 'error', error: event.error },
        }));
        setModalMsg(`${event.error || 'Could not import this Telegram file.'}`);
      } else if (event.phase === 'batch_complete') {
        batchCompleted = true;
        if (event.failedCount) {
          setModalMsg(`${event.successCount} file(s) imported; ${event.failedCount} failed. Select failed files to retry.`);
        }
      }
    };

    try {
      const response = await fetch('/cloud/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
        folderId: data?.folder?.folderId,
        peerId: selectedChat,
          messageIds,
        }),
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || 'Could not import Telegram files.');
      }
      if (!response.body) throw new Error('Import progress is not available in this browser.');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const consumeEvents = flush => {
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = flush ? '' : blocks.pop() || '';
        for (const block of blocks) {
          const dataLine = block.split(/\r?\n/).find(line => line.startsWith('data: '));
          if (dataLine) processEvent(JSON.parse(dataLine.slice(6)));
        }
      };
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        consumeEvents(done);
        if (done) break;
      }
      if (!batchCompleted) throw new Error('Import stream ended before the batch completed.');
    } catch (error) {
      setModalMsg(error.message || 'Could not import Telegram files.');
    } finally {
      setImportBatchActive(false);
      if (importedAny) {
        fetchFolder(filePage);
        await loadSourceMessages(selectedChat);
        setSourceMessages(current => current.map(message =>
          importedIds.has(message.id) ? { ...message, imported: true } : message
        ));
      }
    }
  };

  const handleImportMessage = message => handleImportMessages([message.id]);

  const handleRenameFolder = async (e) => {
    e.preventDefault();
    if (!renameVal.trim()) return;
    setModalMsg(''); setBusy(true);
    const res = await post('/cloud/folder/rename', { folderId: selFolder?.folderId, newName: renameVal.trim() });
    setBusy(false);
    if (res.ok) { setShowRenameFolder(false); fetchFolder(filePage); }
    else { setModalMsg(res.error || 'Failed'); }
  };

  const handleDeleteFolder = async () => {
    if (!selFolder) return;
    setBusy(true);
    await post('/cloud/folder/delete', { folderId: selFolder.folderId });
    setBusy(false);
    setShowDeleteFolder(false);
    fetchFolder(filePage);
  };

  // ── File ops ─────────────────────────────────────────────────────────────────
  const handleRenameFile = async (e) => {
    e.preventDefault();
    if (!renameVal.trim()) return;
    setModalMsg(''); setBusy(true);
    // Use uniqueId — fileId may be empty for bot/upload-saved files
    const res = await post('/cloud/file/rename', { uniqueId: selFile?.uniqueId, newFilename: renameVal.trim() });
    setBusy(false);
    if (res.ok) { setShowRenameFile(false); fetchFolder(filePage); }
    else { setModalMsg(res.error || 'Failed'); }
  };

  const handleMoveFile = async (e) => {
    e.preventDefault();
    if (!moveFolder) return;
    setModalMsg(''); setBusy(true);
    const res = await post('/cloud/file/move', { uniqueId: selFile?.uniqueId, newFolderId: moveFolder });
    setBusy(false);
    if (res.ok) { setShowMoveFile(false); fetchFolder(filePage); }
    else { setModalMsg(res.error || 'Failed'); }
  };

  const handleDeleteFile = async () => {
    if (!selFile) return;
    setBusy(true);
    await post('/cloud/file/delete', { uniqueId: selFile.uniqueId });
    setBusy(false);
    setShowDeleteFile(false);
    fetchFolder(filePage);
  };

  const handleShare = async (file) => {
    setShowShareModal(true);
    setShareUrl('');
    setShareError('');
    setShareNotice('');
    setShareBusy(true);
    try {
      const response = await fetch('/cloud/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ uniqueId: file.uniqueId }),
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        throw new Error(result.error || 'Could not create a public share link.');
      }
      setShareUrl(new URL(result.url, window.location.origin).toString());
    } catch (error) {
      setShareError(error.message || 'Could not create a public share link.');
    } finally {
      setShareBusy(false);
    }
  };

  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareNotice('Link copied to clipboard.');
    } catch {
      setShareNotice('Clipboard access is unavailable. Select the link above and copy it manually.');
    }
  };

  // ── Upload — dual-phase real progress, multi-file batch ─────────────────────
  const handleUpload = (e) => {
    e.preventDefault();
    if (!uploadSelection.length || !data?.folder) {
      setUploadSelectionError('Choose files or folders before uploading.');
      return;
    }

    const chunks = [];
    for (let i = 0; i < uploadSelection.length; i += MAX_FILES_PER_UPLOAD) {
      chunks.push(uploadSelection.slice(i, i + MAX_FILES_PER_UPLOAD));
    }
    const failures = [];
    setUploadActive(true); setUploadDone(false); setUploadError('');
    setUploadSelectionError('');
    setUploadFileName(uploadSelection.length === 1 ? uploadSelection[0].file.name : `${uploadSelection.length} files`);
    setSrvPct(0); setSrvDone(false);
    setTgPct(0); setTgLabel(''); setTgStarted(false);
    setBatchFiles(uploadSelection.map(item => ({
      name: item.relativePath || item.file.name,
      status: 'pending',
    })));
    setBatchIndex(0); setBatchTotal(uploadSelection.length);

    const uploadChunk = (items, offset, chunkIndex) => new Promise((resolve, reject) => {
      const formData = new FormData();
      for (const item of items) {
        formData.append('files', item.file);
        formData.append('relativePaths', item.relativePath);
      }
      formData.append('folderId', data.folder.folderId);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/cloud/upload');
      xhr.withCredentials = true;
      let sseOffset = 0;
      let sseBuffer = '';
      let gotComplete = false;
      let chunkError = '';

      const setFileStatus = (index, status) => {
        setBatchFiles(prev => prev.map((file, i) => (i === index ? { ...file, status } : file)));
      };

      const processSSEBuffer = () => {
        const events = sseBuffer.split('\n\n');
        sseBuffer = events.pop() ?? '';
        for (const block of events) {
          for (const line of block.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            try {
              const event = JSON.parse(line.slice(6));
              const fileIndex = typeof event.fileIndex === 'number' ? offset + event.fileIndex : null;
              if (event.phase === 'server_done') {
                const received = Math.round(((offset + items.length) / uploadSelection.length) * 100);
                setSrvPct(received);
                if (offset + items.length === uploadSelection.length) setSrvDone(true);
                setTgStarted(true); setTgPct(0); setTgLabel('');
                if (fileIndex !== null) {
                  setBatchIndex(fileIndex);
                  setUploadFileName(event.fileName || '');
                  setFileStatus(fileIndex, 'active');
                }
              } else if (event.phase === 'telegram_progress') {
                setTgStarted(true);
                setTgPct(event.percent || 0);
                if (event.uploaded && event.total) setTgLabel(`${event.uploaded} / ${event.total}`);
                if (fileIndex !== null) {
                  setBatchIndex(fileIndex);
                  setUploadFileName(event.fileName || '');
                }
              } else if (event.phase === 'file_complete') {
                if (fileIndex !== null) setFileStatus(fileIndex, 'done');
              } else if (event.phase === 'file_error') {
                if (fileIndex !== null) setFileStatus(fileIndex, 'error');
              } else if (event.phase === 'complete') {
                gotComplete = true;
                failures.push(...(event.failures || []));
              } else if (event.phase === 'error') {
                chunkError = event.message || 'Upload failed.';
              }
            } catch {}
          }
        }
      };

      xhr.upload.onprogress = event => {
        if (!event.lengthComputable) return;
        const progress = event.loaded / event.total;
        setSrvPct(Math.min(99, Math.round(((chunkIndex + progress) / chunks.length) * 100)));
      };
      xhr.onprogress = () => {
        const newChunk = xhr.responseText.slice(sseOffset);
        sseOffset = xhr.responseText.length;
        if (!newChunk) return;
        sseBuffer += newChunk;
        processSSEBuffer();
      };
      xhr.onload = () => {
        if (sseBuffer.trim()) {
          sseBuffer += '\n\n';
          processSSEBuffer();
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          let message = `Upload failed (${xhr.status})`;
          try { message = JSON.parse(xhr.responseText)?.message || message; } catch {}
          reject(new Error(message));
        } else if (chunkError) {
          reject(new Error(chunkError));
        } else if (!gotComplete) {
          reject(new Error('Upload response ended before completion.'));
        } else {
          resolve();
        }
      };
      xhr.onerror = () => reject(new Error('Network error during upload.'));
      xhr.send(formData);
    });

    const runUpload = async () => {
      try {
        for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
          await uploadChunk(chunks[chunkIndex], chunkIndex * MAX_FILES_PER_UPLOAD, chunkIndex);
        }
        setSrvPct(100); setSrvDone(true); setTgPct(100); setUploadDone(true);
        await fetchFolder(filePage);
        if (failures.length) {
          setUploadError(`${failures.length} of ${uploadSelection.length} file(s) failed: ${failures.join(', ')}`);
        } else {
          setShowUpload(false);
        }
      } catch (error) {
        setBatchFiles(prev => prev.map(file => (
          file.status === 'pending' || file.status === 'active' ? { ...file, status: 'error' } : file
        )));
        setUploadError(error.message || 'Upload failed.');
        fetchFolder(filePage);
      }
    };

    runUpload();
  };

  // ── Media open ───────────────────────────────────────────────────────────────
  const openFile = (file) => {
    setPreviewFile(file);
  };

  // ── Render ───────────────────────────────────────────────────────────────────
  const { folder, subfolders = [], files = [], breadcrumb = [], allFolders = [] } = data || {};
  const selectedSourceChat = sourceChats.find(chat => chat.peerId === selectedChat);
  const activeImportEntry = Object.entries(importProgress).find(([, progress]) => progress.status === 'active');
  const activeImportProgress = activeImportEntry?.[1];
  const activeImportMessage = activeImportEntry
    ? sourceMessages.find(message => message.id === Number(activeImportEntry[0]))
    : null;
  const filesTotal = data?.filesTotal ?? files.length;
  const totalPages = data?.totalPages ?? 1;
  const pageSize = data?.pageSize ?? 20;

  const renderFileMenu = (file) => (
    <div className="cloud-file-menu" onClick={e => e.stopPropagation()}>
      <button
        className="fmb"
        aria-label={`Actions for ${file.filename}`}
        aria-expanded={openMenu === file.uniqueId}
        onClick={() => setOpenMenu(openMenu === file.uniqueId ? null : file.uniqueId)}
      >
        <i className="fas fa-ellipsis-v" />
      </button>
      <div className={`dm${openMenu === file.uniqueId ? ' open' : ''}`}>
        <button className="di" onClick={() => { openFile(file); setOpenMenu(null); }}>
          <i className={`fas ${isVideo(file.filename) ? 'fa-play' : 'fa-eye'}`} /> Open
        </button>
        <button className="di" onClick={() => {
          window.open(`/download/${encodeURIComponent(file.filename)}?uniqueId=${file.uniqueId}`, '_blank');
          setOpenMenu(null);
        }}>
          <i className="fas fa-download" /> Download
        </button>
        <button className="di" onClick={() => { handleShare(file); setOpenMenu(null); }}>
          <i className="fas fa-share-nodes" /> Share
        </button>
        <button className="di" onClick={() => {
          setSelFile(file); setRenameVal(file.filename); setOpenMenu(null); setShowRenameFile(true);
        }}>
          <i className="fas fa-pencil" /> Rename
        </button>
        <button className="di" onClick={() => {
          setSelFile(file); setMoveFolder(data.folder.folderId); setOpenMenu(null); setShowMoveFile(true);
        }}>
          <i className="fas fa-folder-open" /> Move
        </button>
        <button className="di dng" onClick={() => {
          setSelFile(file); setOpenMenu(null); setShowDeleteFile(true);
        }}>
          <i className="fas fa-trash" /> Delete
        </button>
      </div>
    </div>
  );

  return (
    <Layout activeNav="/cloud">
      {/* Breadcrumb */}
      {!loading && !error && (
        <div className="bc">
          <Link to="/cloud">Cloud</Link>
          {breadcrumb.slice(1).map((crumb, i) => (
            <React.Fragment key={i}>
              <span className="bcs"><i className="fas fa-chevron-right" style={{ fontSize:10 }} /></span>
              {crumb.last
                ? <span className="bcc">{crumb.label}</span>
                : <Link to={crumb.url}>{crumb.label}</Link>
              }
            </React.Fragment>
          ))}
        </div>
      )}

      {/* Page header */}
      {!loading && !error && folder && (
        <div className="ph">
          <div>
            <div className="pt"><i className="fas fa-folder-open" style={{ marginRight:10, color:'var(--pri)' }} />{folder.name}</div>
            <div className="ps">{subfolders.length} subfolder{subfolders.length !== 1 ? 's' : ''} · {filesTotal} file{filesTotal !== 1 ? 's' : ''}</div>
          </div>
          <div className="ba">
            <button className="btn bs" onClick={() => { setModalMsg(''); setShowNewSub(true); }}>
              <i className="fas fa-folder-plus" /> New Subfolder
            </button>
            <button className="btn bs" onClick={openImport}>
              <i className="fab fa-telegram" /> Import from Telegram
            </button>
            <button className="btn bp" onClick={openUploadModal}>
              <i className="fas fa-upload" /> Upload Files
            </button>
          </div>
        </div>
      )}

      {loading && (
        <div className="es"><i className="fas fa-spinner fa-spin" style={{ opacity:1, color:'var(--pri)' }} /><div>Loading…</div></div>
      )}
      {error && (
        <div className="login-err"><i className="fas fa-circle-exclamation" /> {error}</div>
      )}

      {!loading && !error && (
        <div ref={menuRef}>
          {(subfolders.length > 0 || filesTotal > 0) && (
            <section className="cloud-folder-files" aria-busy={filesLoading}>
              <div className="cloud-files-toolbar">
                <div>
                  <div className="st">Contents</div>
                  <div className="cloud-files-count">
                    {subfolders.length + filesTotal} item{subfolders.length + filesTotal !== 1 ? 's' : ''}
                    {subfolders.length > 0 && filesTotal > 0
                      ? ` · ${subfolders.length} folder${subfolders.length !== 1 ? 's' : ''}, ${filesTotal} file${filesTotal !== 1 ? 's' : ''}`
                      : ''}
                  </div>
                </div>
                <div className="cloud-view-toggle" role="group" aria-label="Contents layout">
                  <button
                    type="button"
                    className={fileView === 'grid' ? 'active' : ''}
                    aria-label="Grid view"
                    aria-pressed={fileView === 'grid'}
                    onClick={() => setFileView('grid')}
                  ><i className="fas fa-border-all" /></button>
                  <button
                    type="button"
                    className={fileView === 'list' ? 'active' : ''}
                    aria-label="List view"
                    aria-pressed={fileView === 'list'}
                    onClick={() => setFileView('list')}
                  ><i className="fas fa-list" /></button>
                </div>
              </div>

              {filesLoading && <div className="cloud-files-loading"><i className="fas fa-spinner fa-spin" /> Loading page…</div>}

              {fileView === 'grid' ? (
                <div className="cloud-file-grid">
                  {subfolders.map(sf => (
                    <article
                      key={sf.folderId}
                      className={`cloud-folder-card${openMenu === sf.folderId ? ' menu-open' : ''}`}
                    >
                      <button
                        type="button"
                        className="cloud-folder-card-open"
                        onClick={() => navigate(`/cloud/folder/${folderPath}/${encodeURIComponent(sf.name)}`)}
                        aria-label={`Open folder ${sf.name}`}
                      >
                        <span className="cloud-folder-card-icon"><i className="fas fa-folder" /></span>
                        <span className="cloud-file-name" title={sf.name}>{sf.name}</span>
                        <span className="cloud-folder-card-label">Folder</span>
                      </button>
                      <div className="cloud-folder-card-menu" onClick={event => event.stopPropagation()}>
                        <button
                          type="button"
                          className="fmb"
                          aria-label={`Actions for ${sf.name}`}
                          aria-expanded={openMenu === sf.folderId}
                          onClick={() => setOpenMenu(openMenu === sf.folderId ? null : sf.folderId)}
                        ><i className="fas fa-ellipsis-v" /></button>
                        <div className={`dm${openMenu === sf.folderId ? ' open' : ''}`}>
                          <button className="di" onClick={() => { setSelFolder(sf); setRenameVal(sf.name); setOpenMenu(null); setShowRenameFolder(true); }}>
                            <i className="fas fa-pencil" /> Rename
                          </button>
                          <button className="di dng" onClick={() => { setSelFolder(sf); setOpenMenu(null); setShowDeleteFolder(true); }}>
                            <i className="fas fa-trash" /> Delete
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                  {files.map(file => (
                    <article
                      key={file.uniqueId}
                      className={`cloud-file-card${openMenu === file.uniqueId ? ' menu-open' : ''}`}
                    >
                      <button type="button" className="cloud-file-preview" onClick={() => openFile(file)} aria-label={`Open ${file.filename}`}>
                        <FileThumbnail file={file} />
                        {isVideo(file.filename) && <span className="cloud-file-play"><i className="fas fa-circle-play" /></span>}
                        {file.size > 0 && <span className="cloud-file-size">{fmtSize(file.size)}</span>}
                      </button>
                      <div className="cloud-file-card-info">
                        <button type="button" className="cloud-file-name" title={file.filename} onClick={() => openFile(file)}>
                          {file.filename}
                        </button>
                        <div className="cloud-file-card-meta">
                          <span>{fileTypeLabel(file.filename)}</span>
                          {renderFileMenu(file)}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="cloud-file-list">
                  {subfolders.map(sf => (
                    <div
                      key={sf.folderId}
                      className={`cloud-folder-row${openMenu === sf.folderId ? ' menu-open' : ''}`}
                    >
                      <button
                        type="button"
                        className="cloud-folder-list-icon"
                        onClick={() => navigate(`/cloud/folder/${folderPath}/${encodeURIComponent(sf.name)}`)}
                        aria-label={`Open folder ${sf.name}`}
                      ><i className="fas fa-folder" /></button>
                      <button
                        type="button"
                        className="cloud-file-row-name"
                        title={sf.name}
                        onClick={() => navigate(`/cloud/folder/${folderPath}/${encodeURIComponent(sf.name)}`)}
                      >{sf.name}</button>
                      <span className="cloud-folder-row-label">Folder</span>
                      <div className="cloud-folder-row-menu" onClick={event => event.stopPropagation()}>
                        <button
                          type="button"
                          className="fmb"
                          aria-label={`Actions for ${sf.name}`}
                          aria-expanded={openMenu === sf.folderId}
                          onClick={() => setOpenMenu(openMenu === sf.folderId ? null : sf.folderId)}
                        ><i className="fas fa-ellipsis-v" /></button>
                        <div className={`dm${openMenu === sf.folderId ? ' open' : ''}`}>
                          <button className="di" onClick={() => { setSelFolder(sf); setRenameVal(sf.name); setOpenMenu(null); setShowRenameFolder(true); }}>
                            <i className="fas fa-pencil" /> Rename
                          </button>
                          <button className="di dng" onClick={() => { setSelFolder(sf); setOpenMenu(null); setShowDeleteFolder(true); }}>
                            <i className="fas fa-trash" /> Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {files.map(file => (
                    <div
                      key={file.uniqueId}
                      className={`cloud-file-row${openMenu === file.uniqueId ? ' menu-open' : ''}`}
                    >
                      <button type="button" className="cloud-file-list-preview" onClick={() => openFile(file)} aria-label={`Open ${file.filename}`}>
                        <FileThumbnail file={file} />
                      </button>
                      <button type="button" className="cloud-file-row-name" title={file.filename} onClick={() => openFile(file)}>
                        {file.filename}
                      </button>
                      <span className="cloud-file-row-type">{fileTypeLabel(file.filename)}</span>
                      <span className="cloud-file-row-size">{fmtSize(file.size)}</span>
                      {renderFileMenu(file)}
                    </div>
                  ))}
                </div>
              )}

              {filesTotal > 0 && totalPages > 1 && (
                <nav className="cloud-pagination" aria-label="File pages">
                  <span>
                    Showing {(filePage - 1) * pageSize + 1}–{Math.min(filePage * pageSize, filesTotal)} of {filesTotal}
                  </span>
                  <div className="cloud-pagination-controls">
                    <button type="button" className="btn bs" disabled={filePage <= 1 || filesLoading} onClick={() => changeFilePage(filePage - 1)}>
                      <i className="fas fa-chevron-left" /> Previous
                    </button>
                    <span>Page {filePage} of {totalPages}</span>
                    <button type="button" className="btn bs" disabled={filePage >= totalPages || filesLoading} onClick={() => changeFilePage(filePage + 1)}>
                      Next <i className="fas fa-chevron-right" />
                    </button>
                  </div>
                </nav>
              )}
            </section>
          )}

          {subfolders.length === 0 && filesTotal === 0 && (
            <div className="cloud-empty-state">
              <div className="cloud-empty-illustration" aria-hidden="true">
                <i className="fas fa-folder-open" />
                <span><i className="fas fa-plus" /></span>
              </div>
              <div className="cloud-empty-copy">
                <span className="cloud-empty-eyebrow">A fresh start</span>
                <h2>This folder is empty</h2>
                <p>Add files here or organize them into a new subfolder. Your uploads will appear here.</p>
              </div>
              <div className="cloud-empty-actions">
                <button className="btn bp" onClick={openUploadModal}>
                  <i className="fas fa-upload" /> Upload files
                </button>
                <button className="btn bs" onClick={() => { setModalMsg(''); setShowNewSub(true); }}>
                  <i className="fas fa-folder-plus" /> New subfolder
                </button>
                <button className="btn bs" onClick={openImport}>
                  <i className="fab fa-telegram" /> Import from Telegram
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Upload Modal ── */}
      <Modal open={showUpload} onClose={() => setShowUpload(false)} title="Upload Files" className="upload-modal">
        <form onSubmit={handleUpload}>
          <div className="upload-picker-grid">
            <div className="fg2">
              <label className="fl2" htmlFor="upload-files">Choose files</label>
              <input
                ref={fileInput}
                id="upload-files"
                type="file"
                multiple
                className="fi2 upload-file-input"
                disabled={uploadActive && !uploadDone && !uploadError}
                onChange={event => addUploadSelection(event)}
              />
              <div className="upload-file-hint">
                <i className="fas fa-circle-info" />
                Select one or more files to add to this folder.
              </div>
            </div>
            <div className="fg2">
              <label className="fl2" htmlFor="upload-folders">Choose folders</label>
              <input
                ref={folderInput}
                id="upload-folders"
                type="file"
                multiple
                webkitdirectory=""
                className="fi2 upload-file-input"
                disabled={uploadActive && !uploadDone && !uploadError}
                onChange={event => addUploadSelection(event, true)}
              />
              <div className="upload-file-hint">
                <i className="fas fa-circle-info" />
                Select a folder; choose again to add more. Nested folders and their files keep the same structure.
              </div>
            </div>
          </div>
          {!!uploadSelection.length && (
            <div className="upload-selection-summary">
              <span>
                {uploadSelection.length} file{uploadSelection.length === 1 ? '' : 's'} selected
                {new Set(uploadSelection.map(item => item.relativePath.split('/')[0]).filter(Boolean)).size > 0
                  ? ` across ${new Set(uploadSelection.map(item => item.relativePath.split('/')[0]).filter(Boolean)).size} folder(s)`
                  : ''}
              </span>
              <button
                type="button"
                className="btn bs"
                disabled={uploadActive && !uploadDone && !uploadError}
                onClick={() => { setUploadSelection([]); setUploadSelectionError(''); }}
              >
                Clear
              </button>
            </div>
          )}
          {uploadSelectionError && (
            <div className="login-err upload-selection-error" role="alert">
              <i className="fas fa-circle-exclamation" /> {uploadSelectionError}
            </div>
          )}

          {/* Dual-phase progress — only shown while/after active */}
          {uploadActive && (
            <div className="upload-progress-panel">
              {/* Batch file list */}
              {batchFiles.length > 1 && (
                <div style={{
                  display: 'flex', flexDirection: 'column', gap: 6,
                  maxHeight: 140, overflowY: 'auto',
                  paddingBottom: 8, borderBottom: '1px solid var(--brd)',
                }}>
                  <div style={{ fontSize: 11, color: 'var(--txt-m)', marginBottom: 2 }}>
                    File {Math.min(batchIndex + 1, batchTotal)} of {batchTotal}
                  </div>
                  {batchFiles.map((f, i) => (
                    <div key={i} style={{ display:'flex', alignItems:'center', gap:8, fontSize:12 }}>
                      <i className={`fas ${
                        f.status === 'done' ? 'fa-circle-check' :
                        f.status === 'error' ? 'fa-circle-exclamation' :
                        f.status === 'active' ? 'fa-spinner fa-spin' : 'fa-clock'
                      }`} style={{
                        color: f.status === 'done' ? 'var(--green)' :
                               f.status === 'error' ? 'var(--red)' :
                               f.status === 'active' ? 'var(--pri)' : 'var(--txt-d)',
                        width: 14, flexShrink: 0,
                      }} />
                      <span style={{
                        wordBreak: 'break-all',
                        color: f.status === 'active' ? 'var(--txt)' : 'var(--txt-m)',
                        flex: 1,
                      }}>{f.name}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Current file name */}
              <div style={{ fontSize: 12, color: 'var(--txt-m)', display:'flex', alignItems:'center', gap:6 }}>
                <i className="fas fa-file" style={{ color:'var(--pri)' }} />
                <span style={{ wordBreak:'break-all', color:'var(--txt)' }}>{uploadFileName}</span>
              </div>

              {/* Phase 1 — Browser → Server */}
              <div>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:5 }}>
                  <span style={{ fontSize:11, color: srvDone ? 'var(--green)' : 'var(--txt-m)', display:'flex', alignItems:'center', gap:5 }}>
                    {srvDone
                      ? <><i className="fas fa-circle-check" style={{ color:'var(--green)' }} /> Server received</>
                      : <><i className="fas fa-upload" style={{ color:'var(--pri)' }} /> Uploading to server…</>
                    }
                  </span>
                  <span style={{ fontSize:11, fontWeight:600, color: srvDone ? 'var(--green)' : 'var(--txt)' }}>{srvPct}%</span>
                </div>
                <div style={{ height:6, borderRadius:3, background:'var(--surf-4)', overflow:'hidden' }}>
                  <div style={{
                    height:'100%', borderRadius:3,
                    background: srvDone ? 'var(--green)' : 'var(--pri-grad)',
                    width: srvPct + '%',
                    transition: 'width 0.15s ease',
                  }} />
                </div>
              </div>

              {/* Phase 2 — Server → Telegram (shown once TG phase begins) */}
              <div style={{ opacity: tgStarted ? 1 : 0.35, transition:'opacity 0.3s' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:5 }}>
                  <span style={{ fontSize:11, color: tgPct >= 100 ? 'var(--green)' : tgStarted ? '#29a7e1' : 'var(--txt-d)', display:'flex', alignItems:'center', gap:5 }}>
                    {tgPct >= 100
                      ? <><i className="fas fa-circle-check" style={{ color:'var(--green)' }} /> Telegram upload complete</>
                      : tgStarted
                        ? <><i className="fas fa-paper-plane" style={{ color:'#29a7e1' }} /> Sending to Telegram…{tgLabel ? ` ${tgLabel}` : ''}</>
                        : <><i className="fas fa-clock" /> Waiting for Telegram…</>
                    }
                  </span>
                  <span style={{ fontSize:11, fontWeight:600, color: tgPct >= 100 ? 'var(--green)' : tgStarted ? 'var(--txt)' : 'var(--txt-d)' }}>{tgPct}%</span>
                </div>
                <div style={{ height:6, borderRadius:3, background:'var(--surf-4)', overflow:'hidden' }}>
                  <div style={{
                    height:'100%', borderRadius:3,
                    background: tgPct >= 100 ? 'var(--green)' : 'linear-gradient(90deg,#29a7e1,#1d8ab5)',
                    width: tgPct + '%',
                    transition: 'width 0.2s ease',
                  }} />
                </div>
              </div>

              {/* Done / Error */}
              {uploadDone && (
                <div style={{ display:'flex', alignItems:'center', gap:6, color:'var(--green)', fontSize:12, fontWeight:600 }}>
                  <i className="fas fa-circle-check" /> Upload complete!
                </div>
              )}
              {uploadError && (
                <div className="login-err" style={{ marginTop:0, fontSize:12 }}>
                  <i className="fas fa-circle-exclamation" /> {uploadError}
                </div>
              )}
            </div>
          )}

          <div className="upload-actions">
            <button type="button" className="btn bs" onClick={() => setShowUpload(false)}>Close</button>
            <button type="submit" className="btn bp upload-submit"
              disabled={!uploadSelection.length || (uploadActive && !uploadDone && !uploadError)}>
              <i className={`fas ${uploadActive && !uploadDone && !uploadError ? 'fa-spinner fa-spin' : 'fa-upload'}`} />
              {uploadActive && !uploadDone && !uploadError ? 'Uploading…' : 'Upload'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ── Import from Telegram Modal ── */}
      <Modal
        open={showImport}
        onClose={() => setShowImport(false)}
        title="Import from Telegram"
        wide
        className="telegram-import-modal"
        overlayClassName="telegram-import-overlay"
      >
        <div className={`telegram-import-body${selectedChat ? ' has-selected-chat' : ''}`}>
          {modalMsg && <div className="login-err telegram-import-error">{modalMsg}</div>}
          <div className={`telegram-import-content${selectedChat ? ' has-selected-chat' : ''}`}>
          <div className="telegram-import-chat-list" onScroll={loadMoreChatsOnScroll}>
            <div className="telegram-import-pane-title">Choose a chat</div>
            {sourceChats.map(chat => (
              <button
                type="button"
                className="telegram-import-chat"
                key={chat.peerId}
                onClick={() => selectSourceChat(chat.peerId)}
                aria-pressed={selectedChat === chat.peerId}
                disabled={messagesLoading || loadingMoreMessages || importBatchActive}
                style={{
                  width:'100%', display:'flex', alignItems:'center', gap:10, padding:'10px 8px',
                  border:0, borderBottom:'1px solid var(--brd)', cursor:'pointer', textAlign:'left',
                  background:selectedChat === chat.peerId ? 'var(--pri-lo)' : 'transparent',
                  color:'var(--txt)', borderRadius:6,
                  opacity:messagesLoading || loadingMoreMessages || importBatchActive ? 0.65 : 1,
                }}
              >
                <ChatAvatar chat={chat} />
                <span style={{ fontSize:13, fontWeight:600, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                  {chat.title}
                </span>
              </button>
            ))}
            {chatsLoading && sourceChats.length === 0 && (
              <div className="es"><i className="fas fa-spinner fa-spin" /> Loading chats…</div>
            )}
            {!chatsLoading && sourceChats.length === 0 && (
              <div style={{ fontSize:13, color:'var(--txt-m)', padding:12 }}>No Telegram chats found.</div>
            )}
            {loadingMoreChats && <div className="es"><i className="fas fa-spinner fa-spin" /> Loading more chats…</div>}
            {hasMoreChats && !loadingMoreChats && sourceChats.length > 0 && (
              <button type="button" className="btn bs" style={{ width:'100%', marginTop:8 }} onClick={() => loadSourceChats(nextChatCursor, true)}>
                Load 10 more chats
              </button>
            )}
          </div>
          <div className="telegram-import-message-list" onScroll={loadMoreMessagesOnScroll}>
            {selectedSourceChat && (
              <div className="telegram-import-selected-chat">
                <button
                  type="button"
                  className="telegram-import-back"
                  onClick={() => setSelectedChat('')}
                  disabled={importBatchActive}
                >
                  <i className="fas fa-arrow-left" /> <span>All chats</span>
                </button>
                <ChatAvatar key={selectedSourceChat.peerId} chat={selectedSourceChat} className="telegram-import-selected-avatar" />
                <div className="telegram-import-selected-name" title={selectedSourceChat.title}>
                  {selectedSourceChat.title}
                </div>
              </div>
            )}
            {selectedChat && (
              <div className="telegram-import-selection-bar">
                <span>{selectedMessageIds.length}/20 selected</span>
                <div className="telegram-import-selection-actions">
                  <button
                    type="button"
                    className="btn bs"
                    onClick={() => setSelectedMessageIds([])}
                    disabled={!selectedMessageIds.length || importBatchActive}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="btn bp"
                    onClick={() => handleImportMessages()}
                    disabled={!selectedMessageIds.length || importBatchActive}
                  >
                    <i className="fas fa-cloud-arrow-down" />
                    {`Import selected (${selectedMessageIds.length})`}
                  </button>
                </div>
              </div>
            )}
            {!selectedChat && !messagesLoading && (
              <div style={{ fontSize:13, color:'var(--txt-m)', padding:'12px 0' }}>Select a chat to view its latest files.</div>
            )}
            {messagesLoading && <div className="es"><i className="fas fa-spinner fa-spin" /> Loading files…</div>}
            {selectedChat && !messagesLoading && sourceMessages.length === 0 && (
              <div style={{ fontSize:13, color:'var(--txt-m)', padding:'12px 0' }}>
                {hasMoreMessages ? 'No files in these 20 messages. Load older messages to continue.' : 'No media files found in this chat.'}
              </div>
            )}
            {sourceMessages.length > 0 && (
              <div className="telegram-import-message-items">
                {sourceMessages.map(message => {
                  const progress = importProgress[message.id];
                  const isImporting = importBatchActive && progress?.status === 'active';
                  const progressLabel = progress?.mode === 'copy'
                    ? `DL ${progress.downloadPercent || 0}% / UL ${progress.uploadPercent || 0}%`
                    : 'Importing…';
                  return (
                  <div key={message.id} className="telegram-import-message">
                    <input
                      type="checkbox"
                      className="telegram-import-checkbox"
                      checked={selectedMessageIds.includes(message.id)}
                      disabled={Boolean(message.imported || importBatchActive)}
                      aria-label={`Select ${message.filename || 'Telegram media'}`}
                      onChange={() => toggleSourceMessage(message.id)}
                    />
                    <i className="fas fa-file telegram-import-message-icon" />
                    <div className="telegram-import-message-info">
                      <div className="telegram-import-filename">{message.filename || 'Telegram media'}</div>
                      <div className="telegram-import-message-meta" title={message.caption || ''}>
                        {message.size ? fmtSize(message.size) : 'Size unavailable'}
                        {message.caption ? ` · ${message.caption}` : ''}
                        {message.protected ? ' · forwarding restricted' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn ${message.imported ? 'bs' : 'bp'}${isImporting && progress?.mode === 'copy' ? ' telegram-import-progress-button' : ''}`}
                      disabled={Boolean(message.imported || importBatchActive)}
                      title={progress?.error || undefined}
                      onClick={() => handleImportMessage(message)}
                    >
                      {isImporting
                        ? progress?.mode === 'copy'
                          ? progressLabel
                          : <><i className="fas fa-spinner fa-spin" /> {progressLabel}</>
                        : message.imported ? <><i className="fas fa-circle-check" /> Imported</>
                          : progress?.status === 'error' ? 'Retry'
                            : message.protected ? 'Save copy' : 'Import'}
                    </button>
                  </div>
                  );
                })}
              </div>
            )}
            {loadingMoreMessages && <div className="es"><i className="fas fa-spinner fa-spin" /> Loading older messages…</div>}
            {hasMoreMessages && !loadingMoreMessages && (
              <button type="button" className="btn bs" style={{ width:'100%', marginTop:8 }} onClick={() => loadSourceMessages(selectedChat, nextMessageOffset, true)}>
                Load 20 older messages
              </button>
            )}
          </div>
          </div>
          <div className="telegram-import-footer">
            <button type="button" className="btn bs" onClick={() => setShowImport(false)}>Close</button>
          </div>
        </div>
      </Modal>

      {/* ── New Subfolder Modal ── */}
      <Modal open={showNewSub} onClose={() => setShowNewSub(false)} title="Create Subfolder">
        <form onSubmit={handleCreateSubfolder}>
          {modalMsg && <div className="login-err" style={{ marginBottom:14 }}>{modalMsg}</div>}
          <div className="fg2">
            <label className="fl2">Folder Name</label>
            <input className="fi2" type="text" placeholder="Subfolder Name" value={subName} onChange={e => setSubName(e.target.value)} autoFocus required />
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button type="button" className="btn bs" style={{ flex:1 }} onClick={() => setShowNewSub(false)}>Cancel</button>
            <button type="submit" className="btn bp" style={{ flex:2 }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Creating…</> : 'Create'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ── Rename Folder Modal ── */}
      <Modal open={showRenameFolder} onClose={() => setShowRenameFolder(false)} title="Rename Folder">
        <form onSubmit={handleRenameFolder}>
          {modalMsg && <div className="login-err" style={{ marginBottom:14 }}>{modalMsg}</div>}
          <div className="fg2">
            <label className="fl2">New Name</label>
            <input className="fi2" type="text" value={renameVal} onChange={e => setRenameVal(e.target.value)} autoFocus required />
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button type="button" className="btn bs" style={{ flex:1 }} onClick={() => setShowRenameFolder(false)}>Cancel</button>
            <button type="submit" className="btn bp" style={{ flex:2 }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Renaming…</> : 'Rename'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ── Delete Folder Modal ── */}
      <Modal open={showDeleteFolder} onClose={() => setShowDeleteFolder(false)} title="Delete Folder?">
        <p style={{ fontSize:13, color:'var(--txt-m)', marginBottom:20, lineHeight:1.6 }}>
          Delete <strong style={{ color:'var(--txt)' }}>{selFolder?.name}</strong> and all its files?
        </p>
        <div style={{ display:'flex', gap:8 }}>
          <button className="btn bs" style={{ flex:1 }} onClick={() => setShowDeleteFolder(false)}>Cancel</button>
          <button className="btn bd" style={{ flex:1 }} onClick={handleDeleteFolder} disabled={busy}>
            {busy ? <><i className="fas fa-spinner fa-spin" /> Deleting…</> : 'Delete'}
          </button>
        </div>
      </Modal>

      {/* ── Rename File Modal ── */}
      <Modal open={showRenameFile} onClose={() => setShowRenameFile(false)} title="Rename File">
        <form onSubmit={handleRenameFile}>
          {modalMsg && <div className="login-err" style={{ marginBottom:14 }}>{modalMsg}</div>}
          <div className="fg2">
            <label className="fl2">New Filename</label>
            <input className="fi2" type="text" value={renameVal} onChange={e => setRenameVal(e.target.value)} autoFocus required />
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button type="button" className="btn bs" style={{ flex:1 }} onClick={() => setShowRenameFile(false)}>Cancel</button>
            <button type="submit" className="btn bp" style={{ flex:2 }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Renaming…</> : 'Rename'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ── Move File Modal ── */}
      <Modal open={showMoveFile} onClose={() => setShowMoveFile(false)} title="Move File">
        <form onSubmit={handleMoveFile}>
          {modalMsg && <div className="login-err" style={{ marginBottom:14 }}>{modalMsg}</div>}
          <div className="fg2">
            <label className="fl2">Move to Folder</label>
            <select className="fi2" value={moveFolder} onChange={e => setMoveFolder(e.target.value)} required>
              <option value="">Select folder…</option>
              {allFolders.map(f => (
                <option key={f.folderId} value={f.folderId}>{f.name}</option>
              ))}
            </select>
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button type="button" className="btn bs" style={{ flex:1 }} onClick={() => setShowMoveFile(false)}>Cancel</button>
            <button type="submit" className="btn bp" style={{ flex:2 }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Moving…</> : 'Move File'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ── Delete File Modal ── */}
      <Modal open={showDeleteFile} onClose={() => setShowDeleteFile(false)} title="Delete File?">
        <p style={{ fontSize:13, color:'var(--txt-m)', marginBottom:20, lineHeight:1.6 }}>
          Delete <strong style={{ color:'var(--txt)' }}>{selFile?.filename}</strong> from the database? The Telegram message is not deleted.
        </p>
        <div style={{ display:'flex', gap:8 }}>
          <button className="btn bs" style={{ flex:1 }} onClick={() => setShowDeleteFile(false)}>Cancel</button>
          <button className="btn bd" style={{ flex:1 }} onClick={handleDeleteFile} disabled={busy}>
            {busy ? <><i className="fas fa-spinner fa-spin" /> Deleting…</> : 'Delete'}
          </button>
        </div>
      </Modal>

      <Modal
        open={showShareModal}
        onClose={() => setShowShareModal(false)}
        title="Public share link"
        className="share-link-modal"
      >
        <div className="share-link-body">
          {shareBusy && <div className="share-link-status"><i className="fas fa-spinner fa-spin" /> Creating public link…</div>}
          {shareError && <div className="login-err share-link-error">{shareError}</div>}
          {shareUrl && (
            <>
              <p className="share-link-description">Anyone with this link can view and download the file.</p>
              <label className="fl2" htmlFor="public-share-url">Share URL</label>
              <div className="share-link-field">
                <input
                  id="public-share-url"
                  className="fi2"
                  type="url"
                  value={shareUrl}
                  readOnly
                  autoFocus
                  onFocus={event => event.currentTarget.select()}
                />
                <button type="button" className="btn bp" onClick={copyShareLink}>
                  <i className="fas fa-copy" /> Copy link
                </button>
              </div>
              {shareNotice && <div className="share-link-notice" role="status">{shareNotice}</div>}
            </>
          )}
          <div className="share-link-actions">
            <button type="button" className="btn bs" onClick={() => setShowShareModal(false)}>Close</button>
          </div>
        </div>
      </Modal>

      <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />

      {/* ── Floating upload indicator — visible when modal is closed but upload is running ── */}
      {uploadActive && !showUpload && (
        <UploadFAB
          srvPct={srvPct}
          srvDone={srvDone}
          tgPct={tgPct}
          tgStarted={tgStarted}
          uploadDone={uploadDone}
          uploadError={uploadError}
          uploadFileName={uploadFileName}
          onClick={() => setShowUpload(true)}
        />
      )}
      {importBatchActive && !showImport && (
        <TelegramImportFAB
          progress={activeImportProgress}
          filename={activeImportMessage?.filename}
          stacked={uploadActive && !showUpload}
          onClick={() => {
            setShowUpload(false);
            setShowImport(true);
          }}
        />
      )}

      <style>{`
        @keyframes fabIn {
          0%   { opacity:0; transform: scale(0.6) translateY(20px); }
          100% { opacity:1; transform: scale(1)   translateY(0);    }
        }
      `}</style>
    </Layout>
  );
}

function FilePreviewModal({ file, onClose }) {
  useEffect(() => {
    if (!file) return undefined;
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = event => {
      if (event.key === 'Escape') onClose();
    };
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [file?.uniqueId]);

  if (!file) return null;
  const kind = previewKind(file.filename);
  const downloadUrl = `/download/${encodeURIComponent(file.filename)}?uniqueId=${encodeURIComponent(file.uniqueId)}`;

  return (
    <div
      className="cloud-preview-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${file.filename}`}
      onMouseDown={event => event.target === event.currentTarget && onClose()}
    >
      <div className="cloud-preview-shell">
        <header className="cloud-preview-header">
          <div className="cloud-preview-file-heading">
            <span className="cloud-preview-file-icon"><i className={`fas ${fileIcon(file.filename).icon}`} /></span>
            <span className="cloud-preview-file-name" title={file.filename}>{file.filename}</span>
            <span className="cloud-preview-kind">{kind === 'unsupported' ? 'File preview' : fileTypeLabel(file.filename)}</span>
          </div>
          <div className="cloud-preview-actions">
            <a className="cloud-preview-action" href={downloadUrl} target="_blank" rel="noreferrer">
              <i className="fas fa-download" /><span>Download</span>
            </a>
            <button type="button" className="cloud-preview-close" onClick={onClose} aria-label="Close preview">
              <i className="fas fa-times" />
            </button>
          </div>
        </header>
        <main className="cloud-preview-stage">
          <FilePreviewBody file={file} kind={kind} downloadUrl={downloadUrl} />
        </main>
      </div>
    </div>
  );
}

function FilePreviewBody({ file, kind, downloadUrl }) {
  const streamUrl = `/stream/${encodeURIComponent(file.uniqueId)}`;
  if (kind === 'video' || kind === 'audio' || kind === 'image') {
    return <NativeFilePreview file={file} kind={kind} streamUrl={streamUrl} downloadUrl={downloadUrl} />;
  }
  if (kind === 'pdf') {
    return <iframe className="cloud-pdf-preview" src={streamUrl} title={file.filename} />;
  }
  if (['text', 'markdown', 'docx', 'pptx'].includes(kind)) {
    return <AsyncFilePreview file={file} kind={kind} streamUrl={streamUrl} downloadUrl={downloadUrl} />;
  }
  return (
    <UnsupportedFilePreview
      file={file}
      downloadUrl={downloadUrl}
      message="This file format cannot be rendered safely in the browser."
    />
  );
}

function NativeFilePreview({ file, kind, streamUrl, downloadUrl }) {
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const previewError = kind === 'image'
    ? 'This image format is not supported by your browser.'
    : `This ${kind} format or codec is not supported by your browser.`;

  useEffect(() => {
    setFailed(false);
    setZoom(1);
  }, [file.uniqueId]);

  if (failed) {
    return <UnsupportedFilePreview file={file} downloadUrl={downloadUrl} message={previewError} />;
  }
  if (kind === 'image') {
    return (
      <div className="cloud-image-preview">
        <div className="cloud-image-canvas">
          <img
            src={streamUrl}
            alt={file.filename}
            onError={() => setFailed(true)}
            style={{ transform: `scale(${zoom})` }}
          />
        </div>
        <div className="cloud-image-controls" aria-label="Image zoom controls">
          <button type="button" onClick={() => setZoom(value => Math.max(0.25, value - 0.25))} aria-label="Zoom out">
            <i className="fas fa-minus" />
          </button>
          <button type="button" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
          <button type="button" onClick={() => setZoom(value => Math.min(4, value + 0.25))} aria-label="Zoom in">
            <i className="fas fa-plus" />
          </button>
        </div>
      </div>
    );
  }
  if (kind === 'video') {
    return (
      <div className="cloud-media-preview">
        <video src={streamUrl} controls playsInline onError={() => setFailed(true)} />
      </div>
    );
  }
  return (
    <div className="cloud-audio-preview">
      <div className="cloud-audio-art"><i className="fas fa-music" /></div>
      <div className="cloud-audio-title">{file.filename}</div>
      <audio src={streamUrl} controls onError={() => setFailed(true)} />
    </div>
  );
}

function AsyncFilePreview({ file, kind, streamUrl, downloadUrl }) {
  const contentRef = useRef(null);
  const viewerRef = useRef(null);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [html, setHtml] = useState('');

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const maxBytes = 32 * 1024 * 1024;
    setStatus('loading');
    setError('');
    setText('');
    setHtml('');

    const loadPreview = async () => {
      try {
        if (file.size > maxBytes) throw new Error('This file is too large for in-browser preview. Download it to open it.');
        const response = await fetch(streamUrl, { credentials: 'include', signal: controller.signal });
        if (!response.ok) throw new Error(`Could not load preview (${response.status}).`);
        const contentLength = Number(response.headers.get('Content-Length') || file.size || 0);
        if (contentLength > maxBytes) throw new Error('This file is too large for in-browser preview. Download it to open it.');

        if (kind === 'text' || kind === 'markdown') {
          const source = await response.text();
          if (source.length > maxBytes) throw new Error('This file is too large for in-browser preview. Download it to open it.');
          if (kind === 'markdown') {
            const [markedModule, purifierModule] = await Promise.all([import('marked'), import('dompurify')]);
            const rendered = await markedModule.marked.parse(source);
            const safeHtml = purifierModule.default.sanitize(rendered, {
              FORBID_TAGS: ['iframe', 'object', 'embed', 'style', 'form', 'video', 'audio', 'source'],
              FORBID_ATTR: ['style'],
            });
            const parsed = new DOMParser().parseFromString(safeHtml, 'text/html');
            parsed.querySelectorAll('img').forEach(image => {
              if (/^(https?:)?\/\//i.test(image.getAttribute('src') || '')) image.remove();
            });
            parsed.querySelectorAll('a').forEach(link => {
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
            });
            if (!cancelled) setHtml(parsed.body.innerHTML);
          } else if (!cancelled) {
            setText(source);
          }
        } else {
          const buffer = await response.arrayBuffer();
          if (buffer.byteLength > maxBytes) throw new Error('This file is too large for in-browser preview. Download it to open it.');
          if (kind === 'docx') {
            const { renderAsync } = await import('docx-preview');
            if (cancelled || !contentRef.current) return;
            await renderAsync(buffer, contentRef.current, contentRef.current, {
              renderAltChunks: false,
              renderComments: false,
              renderChanges: false,
              ignoreLastRenderedPageBreak: false,
            });
          } else {
            const { PPTXViewer } = await import('pptx-viewer');
            if (cancelled || !contentRef.current) return;
            const viewer = new PPTXViewer(contentRef.current, {
              showControls: true,
              keyboardNavigation: true,
            });
            viewerRef.current = viewer;
            await viewer.load(buffer);
          }
        }
        if (!cancelled) setStatus('ready');
      } catch (previewError) {
        if (cancelled || previewError.name === 'AbortError') return;
        viewerRef.current?.destroy();
        viewerRef.current = null;
        contentRef.current?.replaceChildren();
        setError(previewError.message || 'This file could not be previewed.');
        setStatus('error');
      }
    };

    loadPreview();
    return () => {
      cancelled = true;
      controller.abort();
      viewerRef.current?.destroy();
      viewerRef.current = null;
      contentRef.current?.replaceChildren();
    };
  }, [file.uniqueId, kind, streamUrl]);

  return (
    <div className={`cloud-document-preview cloud-document-${kind}`}>
      {status === 'loading' && (
        <div className="cloud-preview-state"><i className="fas fa-spinner fa-spin" /><span>Preparing preview…</span></div>
      )}
      {status === 'error' && <UnsupportedFilePreview file={file} downloadUrl={downloadUrl} message={error} />}
      {kind === 'text' && status === 'ready' && <pre className="cloud-text-content">{text}</pre>}
      {kind === 'markdown' && status === 'ready' && (
        <article className="cloud-markdown-content" dangerouslySetInnerHTML={{ __html: html }} />
      )}
      {kind === 'docx' && <div className="cloud-docx-content" ref={contentRef} />}
      {kind === 'pptx' && <div className="cloud-pptx-content" ref={contentRef} />}
    </div>
  );
}

function UnsupportedFilePreview({ file, downloadUrl, message }) {
  return (
    <div className="cloud-preview-state cloud-preview-unsupported">
      <span className="cloud-preview-unsupported-icon"><i className={`fas ${fileIcon(file.filename).icon}`} /></span>
      <h2>Preview not available</h2>
      <p>{message}</p>
      <a className="cloud-preview-action" href={downloadUrl} target="_blank" rel="noreferrer">
        <i className="fas fa-download" /> Download {file.filename}
      </a>
    </div>
  );
}

function TelegramImportFAB({ progress, filename, stacked, onClick }) {
  const isCopy = progress?.mode === 'copy';
  const detail = isCopy
    ? `DL ${progress.downloadPercent || 0}% / UL ${progress.uploadPercent || 0}%`
    : filename || 'Click to reopen the importer';

  return (
    <button
      type="button"
      className={`telegram-import-fab${stacked ? ' stacked' : ''}`}
      onClick={onClick}
      title="Click to reopen Telegram import"
      aria-label={`Telegram import in progress. ${detail}. Click to reopen.`}
      aria-live="polite"
    >
      <span className="telegram-import-fab-icon"><i className="fas fa-spinner fa-spin" /></span>
      <span className="telegram-import-fab-copy">
        <strong>{isCopy ? 'Saving copy…' : 'Importing from Telegram…'}</strong>
        <span>{detail}</span>
      </span>
    </button>
  );
}

// ── Floating upload progress FAB ──────────────────────────────────────────────
function UploadFAB({ srvPct, srvDone, tgPct, tgStarted, uploadDone, uploadError, uploadFileName, onClick }) {
  // Map two phases into a single 0-100 overall: server = first 50%, telegram = last 50%
  const overall = uploadDone
    ? 100
    : uploadError
    ? srvDone ? Math.round(50 + tgPct * 0.5) : Math.round(srvPct * 0.5)
    : srvDone
    ? Math.round(50 + tgPct * 0.5)
    : Math.round(srvPct * 0.5);

  const R  = 26;
  const C  = 2 * Math.PI * R;            // circumference
  const offset = C * (1 - overall / 100); // dashoffset → 0 = full ring

  const ringColor = uploadError ? 'var(--red)' : uploadDone ? 'var(--green)' : tgStarted ? '#29a7e1' : 'var(--pri)';
  const icon      = uploadError ? 'fa-circle-exclamation' : uploadDone ? 'fa-circle-check' : tgStarted ? 'fa-paper-plane' : 'fa-cloud-arrow-up';

  // Tooltip label
  const phase = uploadError ? 'Error' : uploadDone ? 'Done' : tgStarted ? 'Uploading to Telegram' : 'Uploading to server';
  const shortName = uploadFileName ? (uploadFileName.length > 22 ? uploadFileName.slice(0, 20) + '…' : uploadFileName) : '';

  return (
    <button
      onClick={onClick}
      title={`${phase}${shortName ? ` — ${shortName}` : ''}\nClick to open`}
      aria-label="Upload progress — click to view"
      style={{
        position:     'fixed',
        bottom:       24,
        right:        24,
        zIndex:       9999,
        width:        64,
        height:       64,
        borderRadius: '50%',
        background:   'var(--surf-2)',
        border:       '1px solid var(--brd-hi)',
        boxShadow:    '0 4px 24px rgba(0,0,0,0.55), 0 0 0 1px rgba(139,92,246,0.15)',
        cursor:       'pointer',
        padding:      0,
        display:      'flex',
        alignItems:   'center',
        justifyContent: 'center',
        animation:    'fabIn 0.35s cubic-bezier(0.34,1.56,0.64,1)',
        outline:      'none',
        transition:   'box-shadow 0.2s, border-color 0.2s',
      }}
      onMouseEnter={e => { e.currentTarget.style.boxShadow = `0 6px 28px rgba(0,0,0,0.7), 0 0 0 2px ${ringColor}`; }}
      onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 4px 24px rgba(0,0,0,0.55), 0 0 0 1px rgba(139,92,246,0.15)'; }}
    >
      {/* Circular SVG progress ring */}
      <svg width="64" height="64" style={{ position:'absolute', top:0, left:0, pointerEvents:'none' }}>
        {/* Track */}
        <circle cx="32" cy="32" r={R} fill="none" stroke="var(--surf-4)" strokeWidth="3.5" />
        {/* Progress arc */}
        <circle
          cx="32" cy="32" r={R}
          fill="none"
          stroke={ringColor}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={C}
          strokeDashoffset={offset}
          transform="rotate(-90 32 32)"
          style={{ transition: 'stroke-dashoffset 0.35s ease, stroke 0.3s' }}
        />
      </svg>

      {/* Center icon + percentage */}
      <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:1, position:'relative', zIndex:1 }}>
        <i className={`fas ${icon}`} style={{ fontSize:16, color:ringColor, transition:'color 0.3s' }} />
        <span style={{ fontSize:10, fontWeight:700, color:'var(--txt)', lineHeight:1, fontVariantNumeric:'tabular-nums' }}>
          {overall}%
        </span>
      </div>
    </button>
  );
}

// ── File preview with lazy-loaded Telegram thumbnails ─────────────────────────
function FileThumbnail({ file }) {
  const [thumbUrl, setThumbUrl] = useState('');
  const [usingDirectFile, setUsingDirectFile] = useState(false);
  const [failed, setFailed] = useState(false);
  const visual = isImage(file.filename) || isVideo(file.filename);
  const directUrl = visual
    ? `/api/cloud/file/${encodeURIComponent(file.uniqueId)}/thumbnail`
    : '';

  useEffect(() => {
    let cancelled = false;
    setThumbUrl('');
    setUsingDirectFile(!file.thumbId);
    setFailed(false);
    if (!file.thumbId) return () => { cancelled = true; };

    fetch(`/api/thumb-url?thumbId=${encodeURIComponent(file.thumbId)}`, { credentials: 'include' })
      .then(response => response.ok ? response.json() : null)
      .then(result => {
        if (cancelled) return;
        if (result?.url) setThumbUrl(result.url);
        else setUsingDirectFile(true);
      })
      .catch(() => { if (!cancelled) setUsingDirectFile(true); });
    return () => { cancelled = true; };
  }, [file.thumbId]);

  const source = file.thumbId && !usingDirectFile ? thumbUrl : directUrl;
  if (visual && source && !failed) {
    return (
      <img
        src={source}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => {
          if (file.thumbId && !usingDirectFile) setUsingDirectFile(true);
          else setFailed(true);
        }}
      />
    );
  }
  return <span className="cloud-file-generic-icon"><i className={`fas ${fileIcon(file.filename).icon}`} /></span>;
}
