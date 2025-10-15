import React, { useState, useRef } from 'react';
import { Download, Play, Square, AlertCircle, CheckCircle, Loader, Eye, Code, FileJson } from 'lucide-react';

export default function PaginatedAPIFetcher() {
  const [apiUrl, setApiUrl] = useState('');
  const [headers, setHeaders] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [results, setResults] = useState([]);
  const [metadata, setMetadata] = useState(null);
  const [logs, setLogs] = useState([]);
  const [progress, setProgress] = useState({ current: 0, total: '?' });
  const [pageResponses, setPageResponses] = useState([]);
  const [selectedResponse, setSelectedResponse] = useState(null);
  const [activeTab, setActiveTab] = useState('logs');
  const abortControllerRef = useRef(null);

  const addLog = (message, type = 'info', details = null) => {
    setLogs(prev => [...prev, { 
      message, 
      type, 
      timestamp: new Date().toISOString(),
      details 
    }]);
  };

  const detectPaginationType = (response, responseHeaders, url, pageData) => {
    const analysis = {
      checks: [],
      detected: null
    };

    // Try to get Link header (may be blocked by CORS)
    let linkHeader = null;
    try {
      linkHeader = responseHeaders.get('link');
      analysis.checks.push({
        method: 'Link Header (RFC 5988)',
        found: !!linkHeader,
        value: linkHeader,
        note: linkHeader ? 'Found and accessible' : 'Not present or blocked by CORS'
      });
      
      if (linkHeader && linkHeader.includes('rel="next"')) {
        analysis.detected = { type: 'link-header', linkHeader };
        return analysis;
      }
    } catch (e) {
      analysis.checks.push({
        method: 'Link Header',
        found: false,
        error: 'CORS may be blocking header access'
      });
    }

    // Check URL parameters for common patterns
    try {
      const urlObj = new URL(url);
      const params = Object.fromEntries(urlObj.searchParams.entries());
      
      analysis.checks.push({
        method: 'URL Parameters',
        found: Object.keys(params).length > 0,
        value: params
      });

      // Check for _page/_limit pattern (JSONPlaceholder style)
      if (params._page || params.page) {
        const pageParam = params._page || params.page;
        const limitParam = params._limit || params.limit || params.per_page;
        
        // If we got data, there might be more pages
        if (pageData.length > 0) {
          analysis.detected = { 
            type: 'url-params', 
            pageParam: params._page ? '_page' : 'page',
            limitParam: params._limit ? '_limit' : (params.limit ? 'limit' : 'per_page'),
            currentPage: parseInt(pageParam)
          };
          analysis.checks.push({
            method: 'URL Parameter Pagination',
            found: true,
            value: `Using ${analysis.detected.pageParam} parameter`
          });
          return analysis;
        }
      }

      // Check for offset/limit pattern
      if (params.offset !== undefined || params.skip !== undefined) {
        const offset = parseInt(params.offset || params.skip || 0);
        const limit = parseInt(params.limit || params.per_page || 10);
        
        analysis.detected = {
          type: 'url-offset',
          offsetParam: params.offset !== undefined ? 'offset' : 'skip',
          limitParam: params.limit ? 'limit' : 'per_page',
          currentOffset: offset,
          limit: limit
        };
        analysis.checks.push({
          method: 'URL Offset Pagination',
          found: true,
          value: `Using ${analysis.detected.offsetParam} parameter`
        });
        return analysis;
      }
    } catch (e) {
      analysis.checks.push({
        method: 'URL Parameter Analysis',
        found: false,
        error: e.message
      });
    }

    // Check common pagination patterns in response body
    const nextUrlCheck = response.next || response.next_page || response.nextPage;
    analysis.checks.push({
      method: 'Next URL in body',
      found: !!nextUrlCheck,
      value: nextUrlCheck
    });
    
    if (nextUrlCheck) {
      analysis.detected = { type: 'next-url', nextKey: nextUrlCheck };
      return analysis;
    }

    const cursorCheck = response.cursor || response.next_cursor;
    analysis.checks.push({
      method: 'Cursor',
      found: !!cursorCheck,
      value: cursorCheck
    });
    
    if (cursorCheck) {
      analysis.detected = { type: 'cursor', cursorKey: cursorCheck };
      return analysis;
    }

    const pageCheck = response.page !== undefined && response.total_pages !== undefined;
    analysis.checks.push({
      method: 'Page numbers in body',
      found: pageCheck,
      value: pageCheck ? `page ${response.page} of ${response.total_pages}` : null
    });
    
    if (pageCheck) {
      analysis.detected = { type: 'page-number', currentPage: response.page, totalPages: response.total_pages };
      return analysis;
    }

    const offsetCheck = response.offset !== undefined && response.limit !== undefined;
    analysis.checks.push({
      method: 'Offset/Limit in body',
      found: offsetCheck,
      value: offsetCheck ? `offset: ${response.offset}, limit: ${response.limit}` : null
    });
    
    if (offsetCheck) {
      const total = response.total || response.total_count || response.count;
      analysis.detected = { type: 'offset', offset: response.offset, limit: response.limit, total };
      return analysis;
    }

    // Check if response has pagination metadata
    if (response.meta || response.pagination) {
      const meta = response.meta || response.pagination;
      analysis.checks.push({
        method: 'Meta/Pagination object',
        found: true,
        value: JSON.stringify(meta).substring(0, 100)
      });
      
      if (meta.next_page) {
        analysis.detected = { type: 'next-url', nextKey: meta.next_page };
        return analysis;
      }
      if (meta.current_page && meta.total_pages) {
        analysis.detected = { type: 'page-number', currentPage: meta.current_page, totalPages: meta.total_pages };
        return analysis;
      }
    }

    analysis.checks.push({
      method: 'Final Analysis',
      found: false,
      value: 'No pagination pattern detected - will use empty response as stop condition'
    });

    analysis.detected = { type: 'unknown' };
    return analysis;
  };

  const extractData = (response) => {
    const dataKeys = ['data', 'results', 'items', 'records', 'entries', 'list'];
    
    for (const key of dataKeys) {
      if (Array.isArray(response[key])) {
        return { data: response[key], extractedFrom: key };
      }
    }

    if (Array.isArray(response)) {
      return { data: response, extractedFrom: 'root array' };
    }

    return { data: [], extractedFrom: 'none - response is not an array' };
  };

  const parseHeaders = (headerString) => {
    const headers = {};
    if (!headerString.trim()) return headers;

    headerString.split('\n').forEach(line => {
      const [key, ...valueParts] = line.split(':');
      if (key && valueParts.length) {
        headers[key.trim()] = valueParts.join(':').trim();
      }
    });
    return headers;
  };

  const parseLinkHeader = (linkHeader) => {
    const links = {};
    linkHeader.split(',').forEach(part => {
      const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
      if (match) {
        links[match[2]] = match[1];
      }
    });
    return links;
  };

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  const fetchWithRetry = async (url, options, retries = 3, backoff = 1000) => {
    let lastError = null;
    
    for (let i = 0; i < retries; i++) {
      try {
        const response = await fetch(url, options);
        
        if (response.status === 429) {
          const retryAfter = response.headers.get('retry-after');
          const waitTime = retryAfter ? parseInt(retryAfter) * 1000 : backoff * Math.pow(2, i);
          addLog(`Rate limited (429). Waiting ${waitTime}ms...`, 'warning', {
            attempt: i + 1,
            maxRetries: retries,
            waitTime
          });
          await sleep(waitTime);
          continue;
        }

        if (!response.ok) {
          const errorBody = await response.text();
          throw new Error(`HTTP ${response.status}: ${response.statusText}. Body: ${errorBody.substring(0, 200)}`);
        }

        return response;
      } catch (error) {
        lastError = error;
        
        // Don't retry on CORS or network errors
        if (error.message.includes('CORS') || error.message.includes('Failed to fetch')) {
          throw error;
        }
        
        if (i === retries - 1) throw error;
        
        const waitTime = backoff * Math.pow(2, i);
        addLog(`Request failed: ${error.message}. Retrying in ${waitTime}ms...`, 'warning', {
          attempt: i + 1,
          maxRetries: retries,
          error: error.message
        });
        await sleep(waitTime);
      }
    }
    
    throw lastError;
  };

  const fetchAllPages = async () => {
    if (!apiUrl.trim()) {
      addLog('Please enter an API URL', 'error');
      return;
    }

    setIsRunning(true);
    setResults([]);
    setLogs([]);
    setPageResponses([]);
    setProgress({ current: 0, total: '?' });
    setSelectedResponse(null);
    
    abortControllerRef.current = new AbortController();
    const startTime = Date.now();
    let allData = [];
    let currentUrl = apiUrl;
    let pageCount = 0;
    let paginationType = null;
    const seenIds = new Set();
    let consecutiveEmpty = 0;
    const maxPages = 100; // Safety limit

    try {
      const requestHeaders = parseHeaders(headers);
      addLog('Starting API fetch...', 'info', { url: apiUrl, headers: requestHeaders });

      while (currentUrl && !abortControllerRef.current.signal.aborted && pageCount < maxPages) {
        pageCount++;
        const pageStartTime = Date.now();
        addLog(`Fetching page ${pageCount}...`, 'info', { url: currentUrl });
        
        let response, responseData, responseHeaders;
        
        try {
          response = await fetchWithRetry(currentUrl, {
            headers: requestHeaders,
            signal: abortControllerRef.current.signal
          });

          responseHeaders = response.headers;
          const contentType = responseHeaders.get('content-type');
          
          // Collect accessible headers
          const accessibleHeaders = {};
          try {
            responseHeaders.forEach((value, key) => {
              accessibleHeaders[key] = value;
            });
          } catch (e) {
            addLog('Some headers may be blocked by CORS', 'warning');
          }
          
          addLog(`Response received: ${response.status} ${response.statusText}`, 'success', {
            status: response.status,
            contentType,
            headers: accessibleHeaders
          });

          // Try to parse as JSON
          const rawText = await response.text();
          try {
            responseData = JSON.parse(rawText);
          } catch (parseError) {
            throw new Error(`Failed to parse JSON response: ${parseError.message}. Response preview: ${rawText.substring(0, 500)}`);
          }

        } catch (fetchError) {
          addLog(`Failed to fetch page ${pageCount}`, 'error', {
            url: currentUrl,
            error: fetchError.message,
            stack: fetchError.stack
          });
          throw fetchError;
        }

        // Extract data from response
        const { data: pageData, extractedFrom } = extractData(responseData);
        
        // Detect pagination on first request OR if previous detection was "unknown"
        if (!paginationType || paginationType.type === 'unknown') {
          const analysis = detectPaginationType(responseData, responseHeaders, currentUrl, pageData);
          paginationType = analysis.detected;
          
          addLog(`Pagination detection ${pageCount === 1 ? 'complete' : 'updated'}`, 'success', {
            detectedType: paginationType.type,
            checks: analysis.checks
          });
        }
        
        addLog(`Extracted ${pageData.length} items from '${extractedFrom}'`, 'info', {
          itemCount: pageData.length,
          extractedFrom,
          sampleItem: pageData[0]
        });
        
        if (pageData.length === 0) {
          consecutiveEmpty++;
          addLog(`Empty response (${consecutiveEmpty} consecutive)`, 'warning');
          if (consecutiveEmpty >= 1) {
            addLog('Empty response detected, stopping pagination', 'info');
            break;
          }
        } else {
          consecutiveEmpty = 0;
        }

        // Deduplicate
        const dedupedData = pageData.filter(item => {
          const id = item.id || item._id || item.uuid || JSON.stringify(item);
          if (seenIds.has(id)) {
            return false;
          }
          seenIds.add(id);
          return true;
        });

        if (dedupedData.length < pageData.length) {
          addLog(`Removed ${pageData.length - dedupedData.length} duplicate(s)`, 'warning');
        }

        allData = [...allData, ...dedupedData];
        setResults(allData);

        // Store page response for inspection
        const pageResponse = {
          pageNumber: pageCount,
          url: currentUrl,
          status: response.status,
          headers: {},
          body: responseData,
          extractedItems: dedupedData.length,
          duration: Date.now() - pageStartTime
        };
        
        try {
          responseHeaders.forEach((value, key) => {
            pageResponse.headers[key] = value;
          });
        } catch (e) {
          pageResponse.headers = { note: 'Headers blocked by CORS' };
        }
        
        setPageResponses(prev => [...prev, pageResponse]);
        setProgress(prev => ({ ...prev, current: pageCount }));

        // Determine next URL based on pagination type
        let nextUrl = null;

        switch (paginationType.type) {
          case 'link-header':
            try {
              const links = parseLinkHeader(responseHeaders.get('link'));
              nextUrl = links.next;
              addLog(`Next URL from Link header: ${nextUrl || 'none'}`, 'info');
            } catch (e) {
              addLog('Could not read Link header (CORS issue)', 'warning');
            }
            break;

          case 'url-params':
            // JSONPlaceholder style: _page and _limit
            const urlObj = new URL(currentUrl);
            const currentPage = parseInt(urlObj.searchParams.get(paginationType.pageParam));
            const limit = parseInt(urlObj.searchParams.get(paginationType.limitParam) || '10');
            
            // Continue if we got a full page of results
            if (pageData.length >= limit) {
              urlObj.searchParams.set(paginationType.pageParam, currentPage + 1);
              nextUrl = urlObj.toString();
              addLog(`Next page: ${currentPage + 1} (got ${pageData.length} items, limit is ${limit})`, 'info');
            } else {
              addLog(`Last page detected: got ${pageData.length} items, which is less than limit of ${limit}`, 'info');
            }
            break;

          case 'url-offset':
            const urlObj2 = new URL(currentUrl);
            const currentOffset = parseInt(urlObj2.searchParams.get(paginationType.offsetParam) || '0');
            const limit2 = parseInt(urlObj2.searchParams.get(paginationType.limitParam) || '10');
            
            if (pageData.length >= limit2) {
              urlObj2.searchParams.set(paginationType.offsetParam, currentOffset + limit2);
              nextUrl = urlObj2.toString();
              addLog(`Next offset: ${currentOffset + limit2}`, 'info');
            }
            break;

          case 'next-url':
            nextUrl = responseData.next || responseData.next_page || responseData.nextPage || 
                     (responseData.meta && responseData.meta.next_page) ||
                     (responseData.pagination && responseData.pagination.next_page);
            addLog(`Next URL from body: ${nextUrl || 'none'}`, 'info');
            break;

          case 'cursor':
            const cursor = responseData.cursor || responseData.next_cursor || 
                          (responseData.meta && responseData.meta.cursor) ||
                          (responseData.pagination && responseData.pagination.cursor);
            if (cursor) {
              const urlObj3 = new URL(currentUrl);
              urlObj3.searchParams.set('cursor', cursor);
              nextUrl = urlObj3.toString();
              addLog(`Next URL with cursor: ${nextUrl}`, 'info', { cursor });
            }
            break;

          case 'page-number':
            const currentPage2 = responseData.page || (responseData.meta && responseData.meta.current_page) || pageCount;
            const totalPages = responseData.total_pages || (responseData.meta && responseData.meta.total_pages) || paginationType.totalPages;
            
            if (currentPage2 < totalPages) {
              const urlObj4 = new URL(currentUrl);
              urlObj4.searchParams.set('page', currentPage2 + 1);
              nextUrl = urlObj4.toString();
              addLog(`Next page: ${currentPage2 + 1} of ${totalPages}`, 'info');
            }
            break;

          case 'offset':
            const offset = responseData.offset !== undefined ? responseData.offset : (pageCount - 1) * (paginationType.limit || 100);
            const limit3 = responseData.limit || paginationType.limit || 100;
            const total = responseData.total || responseData.total_count || paginationType.total;
            
            if (offset + limit3 < total) {
              const urlObj5 = new URL(currentUrl);
              urlObj5.searchParams.set('offset', offset + limit3);
              urlObj5.searchParams.set('limit', limit3);
              nextUrl = urlObj5.toString();
              addLog(`Next offset: ${offset + limit3}`, 'info');
            }
            break;

          case 'unknown':
            addLog(`Unknown pagination type - stopping after empty response`, 'warning', {
              responseKeys: Object.keys(responseData),
              dataLength: pageData.length
            });
            break;
        }

        currentUrl = nextUrl;

        if (!nextUrl) {
          addLog(`No more pages to fetch (no next URL generated)`, 'info');
          break;
        }
        
        if (pageData.length === 0) {
          addLog(`Stopping due to empty response`, 'info');
          break;
        }

        await sleep(100);
      }

      if (pageCount >= maxPages) {
        addLog(`Reached maximum page limit (${maxPages}) - stopping for safety`, 'warning');
      }

      const endTime = Date.now();
      const duration = ((endTime - startTime) / 1000).toFixed(2);

      setMetadata({
        totalPages: pageCount,
        totalRecords: allData.length,
        uniqueRecords: seenIds.size,
        duplicatesRemoved: allData.length - seenIds.size,
        duration: `${duration}s`,
        paginationType: paginationType.type
      });

      addLog(`Fetch completed successfully!`, 'success', {
        totalRecords: allData.length,
        totalPages: pageCount,
        duration: `${duration}s`
      });

    } catch (error) {
      if (error.name === 'AbortError') {
        addLog('Fetch cancelled by user', 'warning');
      } else {
        addLog(`Critical error: ${error.message}`, 'error', {
          name: error.name,
          message: error.message,
          stack: error.stack
        });
      }
    } finally {
      setIsRunning(false);
      abortControllerRef.current = null;
    }
  };

  const stopFetch = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
  };

  const exportData = (format) => {
    if (results.length === 0) {
      addLog('No data to export', 'error');
      return;
    }

    let content, mimeType, filename;

    if (format === 'json') {
      content = JSON.stringify(results, null, 2);
      mimeType = 'application/json';
      filename = 'api-data.json';
    } else if (format === 'csv') {
      const headers = Object.keys(results[0] || {});
      const csvRows = [headers.join(',')];
      
      results.forEach(row => {
        const values = headers.map(header => {
          const value = row[header];
          const escaped = String(value).replace(/"/g, '""');
          return `"${escaped}"`;
        });
        csvRows.push(values.join(','));
      });
      
      content = csvRows.join('\n');
      mimeType = 'text/csv';
      filename = 'api-data.csv';
    }

    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);

    addLog(`Exported ${results.length} records as ${format.toUpperCase()}`, 'success');
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-blue-900 to-slate-900 p-6">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-8">
          <h1 className="text-4xl font-bold text-white mb-2">Paginated API Fetcher</h1>
          <p className="text-blue-200">Automatically fetch and process all data from paginated APIs</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Configuration Panel */}
          <div className="bg-white/10 backdrop-blur-lg rounded-xl p-6 border border-white/20">
            <h2 className="text-xl font-semibold text-white mb-4">Configuration</h2>
            
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-blue-200 mb-2">
                  API URL *
                </label>
                <input
                  type="text"
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  placeholder="https://jsonplaceholder.typicode.com/posts?_page=1&_limit=10"
                  className="w-full px-4 py-2 bg-white/5 border border-white/20 rounded-lg text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                  disabled={isRunning}
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-blue-200 mb-2">
                  Headers (Optional)
                </label>
                <textarea
                  value={headers}
                  onChange={(e) => setHeaders(e.target.value)}
                  placeholder="Authorization: Bearer token&#10;Content-Type: application/json"
                  rows={3}
                  className="w-full px-4 py-2 bg-white/5 border border-white/20 rounded-lg text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono text-sm"
                  disabled={isRunning}
                />
              </div>

              <div className="flex gap-3">
                {!isRunning ? (
                  <button
                    onClick={fetchAllPages}
                    className="flex-1 flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-colors"
                  >
                    <Play size={20} />
                    Start Fetch
                  </button>
                ) : (
                  <button
                    onClick={stopFetch}
                    className="flex-1 flex items-center justify-center gap-2 px-6 py-3 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg transition-colors"
                  >
                    <Square size={20} />
                    Stop
                  </button>
                )}
              </div>

              {isRunning && (
                <div className="bg-white/5 rounded-lg p-4 border border-white/20">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-blue-200 font-medium">Progress</span>
                    <span className="text-white font-semibold">
                      Page {progress.current} {progress.total !== '?' && `/ ${progress.total}`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Loader className="animate-spin text-blue-400" size={20} />
                    <span className="text-blue-300 text-sm">Fetching data...</span>
                  </div>
                </div>
              )}

              {metadata && !isRunning && (
                <div className="bg-white/5 rounded-lg p-4 border border-white/20 space-y-2">
                  <h3 className="text-white font-semibold mb-3">Summary</h3>
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div className="text-blue-200">Total Records:</div>
                    <div className="text-white font-semibold">{metadata.totalRecords}</div>
                    
                    <div className="text-blue-200">Total Pages:</div>
                    <div className="text-white font-semibold">{metadata.totalPages}</div>
                    
                    <div className="text-blue-200">Duration:</div>
                    <div className="text-white font-semibold">{metadata.duration}</div>
                    
                    <div className="text-blue-200">Pagination Type:</div>
                    <div className="text-white font-semibold capitalize">{metadata.paginationType}</div>
                  </div>
                </div>
              )}

              {results.length > 0 && !isRunning && (
                <div className="space-y-2">
                  <h3 className="text-white font-semibold">Export Data</h3>
                  <div className="flex gap-2">
                    <button
                      onClick={() => exportData('json')}
                      className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors"
                    >
                      <Download size={18} />
                      JSON
                    </button>
                    <button
                      onClick={() => exportData('csv')}
                      className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors"
                    >
                      <Download size={18} />
                      CSV
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Logs and Response Inspector */}
          <div className="lg:col-span-2 bg-white/10 backdrop-blur-lg rounded-xl p-6 border border-white/20">
            <div className="flex items-center gap-4 mb-4">
              <button
                onClick={() => setActiveTab('logs')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
                  activeTab === 'logs' 
                    ? 'bg-blue-600 text-white' 
                    : 'bg-white/5 text-blue-200 hover:bg-white/10'
                }`}
              >
                <FileJson size={18} />
                Activity Log
              </button>
              <button
                onClick={() => setActiveTab('responses')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
                  activeTab === 'responses' 
                    ? 'bg-blue-600 text-white' 
                    : 'bg-white/5 text-blue-200 hover:bg-white/10'
                }`}
              >
                <Code size={18} />
                Page Responses ({pageResponses.length})
              </button>
            </div>

            {activeTab === 'logs' && (
              <div className="bg-black/30 rounded-lg p-4 h-[500px] overflow-y-auto space-y-2 font-mono text-xs">
                {logs.length === 0 ? (
                  <p className="text-white/40 text-center py-8">No activity yet. Start a fetch to see logs.</p>
                ) : (
                  logs.map((log, index) => (
                    <div key={index} className="border-b border-white/10 pb-2">
                      <div className="flex items-start gap-2 mb-1">
                        {log.type === 'error' && <AlertCircle size={14} className="text-red-400 mt-0.5 flex-shrink-0" />}
                        {log.type === 'success' && <CheckCircle size={14} className="text-green-400 mt-0.5 flex-shrink-0" />}
                        {log.type === 'warning' && <AlertCircle size={14} className="text-yellow-400 mt-0.5 flex-shrink-0" />}
                        {log.type === 'info' && <span className="text-blue-400 mt-0.5 flex-shrink-0">•</span>}
                        <div className="flex-1">
                          <span className={`${
                            log.type === 'error' ? 'text-red-300' :
                            log.type === 'success' ? 'text-green-300' :
                            log.type === 'warning' ? 'text-yellow-300' :
                            'text-blue-200'
                          }`}>
                            {log.message}
                          </span>
                          {log.details && (
                            <details className="mt-1">
                              <summary className="text-white/60 cursor-pointer hover:text-white/80 text-xs">
                                View details
                              </summary>
                              <pre className="text-white/70 text-xs mt-1 p-2 bg-black/20 rounded overflow-x-auto max-h-40">
                                {JSON.stringify(log.details, null, 2)}
                              </pre>
                            </details>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'responses' && (
              <div className="h-[500px] overflow-y-auto space-y-3">
                {pageResponses.length === 0 ? (
                  <p className="text-white/40 text-center py-8">No responses yet. Start a fetch to see page responses.</p>
                ) : (
                  pageResponses.map((response, index) => (
                    <div key={index} className="bg-black/30 rounded-lg p-4 border border-white/10">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-white font-semibold">Page {response.pageNumber}</span>
                        <button
                          onClick={() => setSelectedResponse(selectedResponse === index ? null : index)}
                          className="flex items-center gap-1 px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded transition-colors"
                        >
                          <Eye size={14} />
                          {selectedResponse === index ? 'Hide' : 'Inspect'}
                        </button>
                      </div>
                      
                      <div className="text-xs text-blue-200 space-y-1">
                        <div className="truncate">URL: {response.url}</div>
                        <div>Status: {response.status} | Items: {response.extractedItems} | Duration: {response.duration}ms</div>
                      </div>

                      {selectedResponse === index && (
                        <div className="mt-3 space-y-2">
                          <details className="bg-black/20 rounded p-2">
                            <summary className="text-white/80 cursor-pointer font-medium text-sm">Response Headers</summary>
                            <pre className="text-white/70 text-xs mt-2 overflow-x-auto">
                              {JSON.stringify(response.headers, null, 2)}
                            </pre>
                          </details>
                          
                          <details open className="bg-black/20 rounded p-2">
                            <summary className="text-white/80 cursor-pointer font-medium text-sm">Response Body</summary>
                            <pre className="text-white/70 text-xs mt-2 overflow-x-auto max-h-64">
                              {JSON.stringify(response.body, null, 2)}
                            </pre>
                          </details>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* Data Preview */}
        {results.length > 0 && (
          <div className="mt-6 bg-white/10 backdrop-blur-lg rounded-xl p-6 border border-white/20">
            <h2 className="text-xl font-semibold text-white mb-4">
              Data Preview ({results.length} records)
            </h2>
            
            <div className="bg-black/30 rounded-lg p-4 overflow-x-auto">
              <pre className="text-xs text-blue-200 whitespace-pre-wrap">
                {JSON.stringify(results.slice(0, 3), null, 2)}
              </pre>
              {results.length > 3 && (
                <p className="text-white/60 text-sm mt-4 text-center">
                  Showing first 3 of {results.length} records. Export to view all data.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}