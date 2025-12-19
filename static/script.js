// ==========================================
// TAB SWITCHING
// ==========================================
function switchTab(tabName) {
    // Stop webcams if switching away from webcam tab
    if (tabName !== 'webcam') {
        stopAllCameras();
    }

    // Update buttons
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    
    // Find and activate the correct button
    const btns = document.querySelectorAll('.tab-btn');
    for (let btn of btns) {
        const onclick = btn.getAttribute('onclick');
        if (onclick && onclick.includes(tabName)) {
            btn.classList.add('active');
            break;
        }
    }

    // Update sections
    document.querySelectorAll('.section').forEach(section => {
        section.classList.remove('active');
    });
    document.getElementById(`${tabName}-section`).classList.add('active');
}

// Drag and Drop Helper
function setupDragAndDrop(dropZoneId, inputId, handleFiles) {
    const dropZone = document.getElementById(dropZoneId);
    const input = document.getElementById(inputId);

    if (!dropZone || !input) {
        console.warn(`⚠️ setupDragAndDrop: Elements not found - ${dropZoneId}, ${inputId}`);
        return;
    }

    dropZone.addEventListener('click', () => input.click());

    input.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            handleFiles(e.target.files);
            // Reset input value to allow selecting the same file again
            e.target.value = '';
        }
    });

    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, preventDefaults, false);
    });

    function preventDefaults(e) {
        e.preventDefault();
        e.stopPropagation();
    }

    ['dragenter', 'dragover'].forEach(eventName => {
        dropZone.addEventListener(eventName, () => dropZone.classList.add('dragover'), false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, () => dropZone.classList.remove('dragover'), false);
    });

    dropZone.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        const files = dt.files;
        handleFiles(files);
    });
}

// Upload handlers are initialized in initializeAll() function

// ==========================================
// MULTI-CAMERA WEBCAM PROCESSING WITH MERGED RESULTS
// ==========================================

// Store available cameras
let availableCameras = [];

// Camera instances
const cameras = {
    1: {
        stream: null,
        websocket: null,
        isRunning: false,
        deviceId: null
    },
    2: {
        stream: null,
        websocket: null,
        isRunning: false,
        deviceId: null
    }
};

// Shared merged WebSocket (for merged results)
let mergedWebSocket = null;

// Get DOM elements for both cameras
function getCameraElements(camId) {
    return {
        video: document.getElementById(`webcam-video-${camId}`),
        canvas: document.getElementById(`webcam-canvas-${camId}`),
        startBtn: document.getElementById(`start-webcam-btn-${camId}`),
        stopBtn: document.getElementById(`stop-webcam-btn-${camId}`),
        status: document.getElementById(`webcam-status-${camId}`),
        select: document.getElementById(`camera-select-${camId}`),
        nameLabel: document.getElementById(`camera${camId}-name`),
        panel: document.getElementById(`webcam-video-${camId}`)?.closest('.camera-panel'),
        // Performance elements
        fpsDisplay: document.getElementById(`fps-${camId}`),
        inferenceDisplay: document.getElementById(`inference-${camId}`),
        detectionsDisplay: document.getElementById(`detections-${camId}`),
        resolutionDisplay: document.getElementById(`resolution-${camId}`),
        detectionList: document.getElementById(`detection-list-${camId}`)
    };
}

// Enumerate available cameras
async function enumerateCameras() {
    try {
        // Request permission first to get full device info
        await navigator.mediaDevices.getUserMedia({ video: true })
            .then(stream => {
                stream.getTracks().forEach(track => track.stop());
            });

        const devices = await navigator.mediaDevices.enumerateDevices();
        availableCameras = devices.filter(device => device.kind === 'videoinput');

        console.log('📹 Available cameras:', availableCameras);

        // Update all camera selects
        updateCameraSelects();

        return availableCameras;
    } catch (err) {
        console.error('Error enumerating cameras:', err);
        alert(`Không thể liệt kê camera. Lỗi: ${err.message}\nHãy đảm bảo bạn đã cấp quyền truy cập camera.`);
        return [];
    }
}

// Update camera dropdown options
function updateCameraSelects() {
    const selects = [
        document.getElementById('camera-select-1'),
        document.getElementById('camera-select-2')
    ];

    selects.forEach((select, index) => {
        if (!select) return;

        const currentValue = select.value;
        select.innerHTML = `<option value="">-- Chọn Camera ${index + 1} --</option>`;

        availableCameras.forEach((camera, camIndex) => {
            const option = document.createElement('option');
            option.value = camera.deviceId;
            option.textContent = camera.label || `Camera ${camIndex + 1}`;
            
            // Mark OBS camera
            if (camera.label.toLowerCase().includes('obs') || 
                camera.label.toLowerCase().includes('virtual')) {
                option.textContent += ' 🎥 (Virtual)';
            }
            
            select.appendChild(option);
        });

        // Restore previous selection if still available
        if (currentValue) {
            select.value = currentValue;
        }
    });

    // Auto-suggest: first real camera for Cam 1, OBS for Cam 2
    autoSuggestCameras();
}

// Auto-suggest camera assignments
function autoSuggestCameras() {
    const select1 = document.getElementById('camera-select-1');
    const select2 = document.getElementById('camera-select-2');

    if (!select1 || !select2) return;

    // If no selection yet, auto-suggest
    if (!select1.value && !select2.value && availableCameras.length >= 1) {
        // Find OBS/Virtual camera
        const obsCamera = availableCameras.find(cam => 
            cam.label.toLowerCase().includes('obs') || 
            cam.label.toLowerCase().includes('virtual')
        );
        
        // Find real camera (not OBS)
        const realCamera = availableCameras.find(cam => 
            !cam.label.toLowerCase().includes('obs') && 
            !cam.label.toLowerCase().includes('virtual')
        );

        if (realCamera) {
            select1.value = realCamera.deviceId;
        } else if (availableCameras[0]) {
            select1.value = availableCameras[0].deviceId;
        }

        if (obsCamera && availableCameras.length >= 2) {
            select2.value = obsCamera.deviceId;
        } else if (availableCameras.length >= 2) {
            // Use second camera if no OBS found
            const secondCam = availableCameras.find(cam => cam.deviceId !== select1.value);
            if (secondCam) {
                select2.value = secondCam.deviceId;
            }
        }
    }
}

// Start camera with specific device ID
async function startCamera(camId) {
    const cam = cameras[camId];
    const elements = getCameraElements(camId);

    if (!elements.select || !elements.select.value) {
        alert(`Vui lòng chọn camera ${camId} trước!`);
        return;
    }

    const deviceId = elements.select.value;
    cam.deviceId = deviceId;

    console.log(`📹 Starting Camera ${camId}...`);

    try {
        // Get camera stream with specific device
        cam.stream = await navigator.mediaDevices.getUserMedia({
            video: {
                deviceId: { exact: deviceId },
                width: { ideal: 640 },
                height: { ideal: 480 }
            }
        });

        elements.video.srcObject = cam.stream;

        // Wait for video metadata
        elements.video.onloadedmetadata = () => {
            console.log(`📹 Camera ${camId} video metadata loaded: ${elements.video.videoWidth}x${elements.video.videoHeight}`);
            elements.canvas.width = elements.video.videoWidth;
            elements.canvas.height = elements.video.videoHeight;
            
            // Start merged WebSocket if not already started
            startMergedWebSocket();
            
            // Wait a bit for WebSocket to connect, then start sending frames
            const checkAndSend = () => {
                if (mergedWebSocket && mergedWebSocket.readyState === WebSocket.OPEN) {
                    console.log(`✅ Camera ${camId} ready, starting frame capture`);
                    sendFrameForCamera(camId);
                } else if (cam.isRunning) {
                    // WebSocket not ready yet, wait a bit more
                    setTimeout(checkAndSend, 100);
                }
            };
            
            // Give WebSocket time to connect
            setTimeout(checkAndSend, 200);
        };
        
        // Also handle video play event
        elements.video.onplaying = () => {
            console.log(`▶️ Camera ${camId} video started playing`);
        };
        
        // Handle video errors
        elements.video.onerror = (err) => {
            console.error(`❌ Camera ${camId} video error:`, err);
            elements.status.textContent = 'Lỗi video stream';
            elements.status.className = 'camera-status error';
        };

        // Update UI
        elements.startBtn.style.display = 'none';
        elements.stopBtn.style.display = 'inline-block';
        elements.status.textContent = 'Đang kết nối...';
        elements.status.className = 'camera-status';
        cam.isRunning = true;

        // Update camera name
        const selectedCam = availableCameras.find(c => c.deviceId === deviceId);
        if (selectedCam && elements.nameLabel) {
            elements.nameLabel.textContent = selectedCam.label || `Camera ${camId}`;
        }

        // Add active class to panel
        if (elements.panel) {
            elements.panel.classList.add('active');
        }

    } catch (err) {
        console.error(`❌ Error starting camera ${camId}:`, err);
        elements.status.textContent = `Lỗi: ${err.message}`;
        elements.status.className = 'camera-status error';
        alert(`Không thể truy cập Camera ${camId}.\nLỗi: ${err.name} - ${err.message}\n\nNếu đang dùng OBS Virtual Camera, hãy đảm bảo:\n1. OBS đang chạy\n2. Đã bật "Start Virtual Camera" trong OBS`);
    }
}

// Stop specific camera
function stopCamera(camId) {
    const cam = cameras[camId];
    const elements = getCameraElements(camId);

    console.log(`⏹ Stopping Camera ${camId}...`);
    cam.isRunning = false;

    if (cam.stream) {
        cam.stream.getTracks().forEach(track => track.stop());
        cam.stream = null;
    }

    // Update UI
    if (elements.startBtn) elements.startBtn.style.display = 'inline-block';
    if (elements.stopBtn) elements.stopBtn.style.display = 'none';
    if (elements.status) {
        elements.status.textContent = 'Đã dừng';
        elements.status.className = 'camera-status';
    }
    if (elements.nameLabel) {
        elements.nameLabel.textContent = 'Chưa chọn';
    }

    // Remove active class from panel
    if (elements.panel) {
        elements.panel.classList.remove('active');
    }

    // Clear canvas
    if (elements.canvas) {
        const ctx = elements.canvas.getContext('2d');
        ctx.clearRect(0, 0, elements.canvas.width, elements.canvas.height);
    }
    
    // Clear performance stats
    if (elements.fpsDisplay) elements.fpsDisplay.textContent = '--';
    if (elements.inferenceDisplay) elements.inferenceDisplay.textContent = '-- ms';
    if (elements.detectionsDisplay) elements.detectionsDisplay.textContent = '0';
    if (elements.resolutionDisplay) elements.resolutionDisplay.textContent = '--';
    if (elements.detectionList) elements.detectionList.innerHTML = '';
    
    // Close merged WebSocket if no cameras running
    if (!cameras[1].isRunning && !cameras[2].isRunning && mergedWebSocket) {
        mergedWebSocket.close();
        mergedWebSocket = null;
    }
}

// Start merged WebSocket (shared for both cameras)
function startMergedWebSocket() {
    if (mergedWebSocket && mergedWebSocket.readyState === WebSocket.OPEN) {
        return; // Already connected
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws-merged`;

    console.log(`🔌 Starting merged WebSocket: ${wsUrl}`);
    mergedWebSocket = new WebSocket(wsUrl);

    mergedWebSocket.onopen = () => {
        console.log(`✅ Merged WebSocket connected`);
        // Update status for all running cameras
        for (const camId of ["1", "2"]) {
            if (cameras[camId].isRunning) {
                const elements = getCameraElements(camId);
                if (elements.status) {
                    elements.status.textContent = 'Đã kết nối - Đang xử lý...';
                    elements.status.className = 'camera-status';
                }
            }
        }
    };

    mergedWebSocket.onmessage = async (event) => {
        try {
            const data = JSON.parse(event.data);
            
            if (data.error) {
                console.error(`❌ Merged WebSocket error:`, data.error);
                // Update status for the camera that had error
                const camId = data.camera_id || "1";
                const elements = getCameraElements(camId);
                if (elements.status) {
                    elements.status.textContent = `Lỗi: ${data.error}`;
                    elements.status.className = 'camera-status error';
                }
                return;
            }
            
            const camId = data.camera_id;
            const elements = getCameraElements(camId);
            
            // Update status to active
            if (elements.status) {
                elements.status.textContent = 'Đang hoạt động';
                elements.status.className = 'camera-status';
            }
            
            // Update individual camera stats
            updatePerformanceStats(camId, {
                fps: data.fps,
                inference_ms: data.inference_ms,
                detections_count: data.detections_count,
                detections: data.detections,
                resolution: data.resolution
            });
            
            // Draw the image for this camera
            if (data.image && elements.canvas) {
                const img = new Image();
                img.onload = () => {
                    const ctx = elements.canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, elements.canvas.width, elements.canvas.height);
                };
                img.src = 'data:image/jpeg;base64,' + data.image;
            }
            
            // Display merged results in console
            if (data.merged) {
                console.log(`🔀 Merged Results (Cameras: ${data.merged.cameras_active.join(', ')}):`, {
                    '📊 Total Detections': data.merged.total_detections,
                    '🔍 Objects': data.merged.detections.map(d => 
                        `${d.class} (${d.confidence}%)${d.count > 1 ? ` [×${d.count}]` : ''}`
                    ).join(', ')
                });
            }
            
            // Send next frame for this camera
            if (cameras[camId].isRunning) {
                requestAnimationFrame(() => sendFrameForCamera(camId));
            }
        } catch (err) {
            console.error(`❌ Error processing merged frame:`, err);
        }
    };

    mergedWebSocket.onerror = (error) => {
        console.error(`❌ Merged WebSocket error:`, error);
        // Update status for all running cameras
        for (const camId of ["1", "2"]) {
            if (cameras[camId].isRunning) {
                const elements = getCameraElements(camId);
                if (elements.status) {
                    elements.status.textContent = 'Lỗi kết nối WebSocket';
                    elements.status.className = 'camera-status error';
                }
            }
        }
    };

    mergedWebSocket.onclose = () => {
        console.log(`⚠️ Merged WebSocket closed`);
        mergedWebSocket = null;
        // Update status for all running cameras
        for (const camId of ["1", "2"]) {
            if (cameras[camId].isRunning) {
                const elements = getCameraElements(camId);
                if (elements.status) {
                    elements.status.textContent = 'Mất kết nối - Đang thử kết nối lại...';
                    elements.status.className = 'camera-status';
                }
            }
        }
        // Try to reconnect if any camera is still running
        if (cameras[1].isRunning || cameras[2].isRunning) {
            setTimeout(() => {
                if (cameras[1].isRunning || cameras[2].isRunning) {
                    console.log(`🔄 Attempting to reconnect WebSocket...`);
                    startMergedWebSocket();
                }
            }, 2000);
        }
    };
}

// Update performance stats display
function updatePerformanceStats(camId, data) {
    const elements = getCameraElements(camId);
    
    // Update FPS with color coding
    if (elements.fpsDisplay) {
        elements.fpsDisplay.textContent = data.fps || '--';
        elements.fpsDisplay.className = 'perf-value';
        if (data.fps >= 20) {
            elements.fpsDisplay.classList.add('fps-good');
        } else if (data.fps >= 10) {
            elements.fpsDisplay.classList.add('fps-medium');
        } else if (data.fps > 0) {
            elements.fpsDisplay.classList.add('fps-bad');
        }
    }
    
    // Update inference time
    if (elements.inferenceDisplay) {
        elements.inferenceDisplay.textContent = `${data.inference_ms || '--'} ms`;
    }
    
    // Update detection count
    if (elements.detectionsDisplay) {
        elements.detectionsDisplay.textContent = data.detections_count || 0;
    }
    
    // Update resolution
    if (elements.resolutionDisplay) {
        elements.resolutionDisplay.textContent = data.resolution || '--';
    }
    
    // Update detection list
    if (elements.detectionList && data.detections) {
        updateDetectionList(elements.detectionList, data.detections);
    }
}

// Update the detection list UI
function updateDetectionList(listElement, detections) {
    if (!detections || detections.length === 0) {
        listElement.innerHTML = '<div class="no-detections">Không phát hiện đối tượng</div>';
        return;
    }
    
    // Group detections by class
    const grouped = {};
    detections.forEach(det => {
        if (!grouped[det.class]) {
            grouped[det.class] = [];
        }
        grouped[det.class].push(det.confidence);
    });
    
    // Create HTML
    let html = '';
    for (const [className, confidences] of Object.entries(grouped)) {
        const maxConf = Math.max(...confidences);
        const count = confidences.length;
        
        // Determine confidence class
        let confClass = 'low';
        if (maxConf >= 70) confClass = 'high';
        else if (maxConf >= 40) confClass = 'medium';
        
        html += `
            <div class="detection-item">
                <span class="det-class">${className} ${count > 1 ? `(×${count})` : ''}</span>
                <span class="det-conf ${confClass}">${maxConf}%</span>
            </div>
        `;
    }
    
    listElement.innerHTML = html;
}

// Send frame for specific camera to merged WebSocket
function sendFrameForCamera(camId) {
    const cam = cameras[camId];
    const elements = getCameraElements(camId);

    if (!cam.isRunning) {
        return; // Camera not running
    }
    
    if (!mergedWebSocket) {
        console.warn(`⚠️ Camera ${camId}: WebSocket not initialized`);
        return;
    }
    
    if (mergedWebSocket.readyState !== WebSocket.OPEN) {
        console.warn(`⚠️ Camera ${camId}: WebSocket not open (state: ${mergedWebSocket.readyState})`);
        // Try to reconnect
        if (mergedWebSocket.readyState === WebSocket.CLOSED || mergedWebSocket.readyState === WebSocket.CLOSING) {
            startMergedWebSocket();
        }
        return;
    }

    // Check if video is ready
    if (!elements.video || elements.video.readyState !== 4) {
        // Video not ready, try again later
        requestAnimationFrame(() => sendFrameForCamera(camId));
        return;
    }

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = elements.video.videoWidth;
    tempCanvas.height = elements.video.videoHeight;
    
    if (tempCanvas.width === 0 || tempCanvas.height === 0) {
        // Video dimensions not ready
        requestAnimationFrame(() => sendFrameForCamera(camId));
        return;
    }
    
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.drawImage(elements.video, 0, 0);

    tempCanvas.toBlob((blob) => {
        if (!blob) {
            console.warn(`⚠️ Camera ${camId}: Failed to create blob`);
            requestAnimationFrame(() => sendFrameForCamera(camId));
            return;
        }
        
        if (mergedWebSocket && mergedWebSocket.readyState === WebSocket.OPEN) {
            // Convert blob to base64
            const reader = new FileReader();
            reader.onloadend = () => {
                if (mergedWebSocket && mergedWebSocket.readyState === WebSocket.OPEN) {
                    const base64data = reader.result;
                    mergedWebSocket.send(JSON.stringify({
                        camera_id: camId.toString(),
                        image: base64data
                    }));
                }
            };
            reader.onerror = () => {
                console.error(`❌ Camera ${camId}: Failed to read blob as base64`);
            };
            reader.readAsDataURL(blob);
        } else {
            console.warn(`⚠️ Camera ${camId}: WebSocket closed while processing frame`);
        }
    }, 'image/jpeg', 0.8);
}

// Stop all cameras
function stopAllCameras() {
    stopCamera(1);
    stopCamera(2);
}

// Start all cameras
async function startAllCameras() {
    await startCamera(1);
    await startCamera(2);
}

// Initialize camera controls
function initializeCameraControls() {
    // Refresh button
    const refreshBtn = document.getElementById('refresh-cameras-btn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', async () => {
            refreshBtn.disabled = true;
            refreshBtn.textContent = '⏳ Đang tải...';
            await enumerateCameras();
            refreshBtn.disabled = false;
            refreshBtn.textContent = '🔄 Refresh';
        });
    }

    // Camera 1 controls
    const startBtn1 = document.getElementById('start-webcam-btn-1');
    const stopBtn1 = document.getElementById('stop-webcam-btn-1');
    if (startBtn1) startBtn1.addEventListener('click', () => startCamera(1));
    if (stopBtn1) stopBtn1.addEventListener('click', () => stopCamera(1));

    // Camera 2 controls
    const startBtn2 = document.getElementById('start-webcam-btn-2');
    const stopBtn2 = document.getElementById('stop-webcam-btn-2');
    if (startBtn2) startBtn2.addEventListener('click', () => startCamera(2));
    if (stopBtn2) stopBtn2.addEventListener('click', () => stopCamera(2));

    // Global controls
    const startAllBtn = document.getElementById('start-all-btn');
    const stopAllBtn = document.getElementById('stop-all-btn');
    if (startAllBtn) startAllBtn.addEventListener('click', startAllCameras);
    if (stopAllBtn) stopAllBtn.addEventListener('click', stopAllCameras);

    // Auto-enumerate cameras on page load
    enumerateCameras();
}

// Legacy support
function stopWebcam() {
    stopAllCameras();
}

// ==========================================
// INITIALIZATION
// ==========================================
function initializeAll() {
    // Initialize upload zones for image, batch, video
    setupDragAndDrop('image-drop-zone', 'image-input', async (files) => {
        const file = files[0];
        const input = document.getElementById('image-input');
        
        if (!file.type.startsWith('image/')) {
            alert('Vui lòng chọn file ảnh.');
            if (input) input.value = '';
            return;
        }
        const formData = new FormData();
        formData.append('file', file);
        const loading = document.getElementById('image-loading');
        const result = document.getElementById('image-result');
        const resultImg = document.getElementById('result-img');
        const downloadBtn = document.getElementById('download-img-btn');
        loading.style.display = 'block';
        result.style.display = 'none';
        try {
            const response = await fetch('/predict/image', { method: 'POST', body: formData });
            if (!response.ok) throw new Error('Prediction failed');
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            resultImg.src = url;
            downloadBtn.href = url;
            downloadBtn.download = `pred_${file.name}`;
            result.style.display = 'block';
        } catch (error) {
            console.error(error);
            alert('Lỗi xử lý ảnh');
        } finally {
            loading.style.display = 'none';
            // Reset input to allow selecting the same file again
            if (input) input.value = '';
        }
    });
    
    setupDragAndDrop('batch-drop-zone', 'batch-input', async (files) => {
        const input = document.getElementById('batch-input');
        const formData = new FormData();
        let imageCount = 0;
        for (let i = 0; i < files.length; i++) {
            if (files[i].type.startsWith('image/')) {
                formData.append('files', files[i]);
                imageCount++;
            }
        }
        if (imageCount === 0) {
            alert('Vui lòng chọn ít nhất một file ảnh.');
            if (input) input.value = '';
            return;
        }
        const loading = document.getElementById('batch-loading');
        const result = document.getElementById('batch-result');
        const summary = document.getElementById('batch-summary');
        const list = document.getElementById('batch-list');
        loading.style.display = 'block';
        result.style.display = 'none';
        list.innerHTML = '';
        try {
            const response = await fetch('/predict/images', { method: 'POST', body: formData });
            if (!response.ok) throw new Error('Batch processing failed');
            const data = await response.json();
            summary.textContent = data.message;
            data.files.forEach(filePath => {
                const li = document.createElement('li');
                li.className = 'file-item';
                li.innerHTML = `<span>${filePath.split(/[\\/]/).pop()}</span><span class="status-badge status-success">Done</span>`;
                list.appendChild(li);
            });
            result.style.display = 'block';
        } catch (error) {
            console.error(error);
            alert('Lỗi xử lý batch ảnh');
        } finally {
            loading.style.display = 'none';
            // Reset input to allow selecting the same files again
            if (input) input.value = '';
        }
    });
    
    setupDragAndDrop('video-drop-zone', 'video-input', async (files) => {
        const file = files[0];
        const input = document.getElementById('video-input');
        
        if (!file.type.startsWith('video/')) {
            alert('Vui lòng chọn file video.');
            if (input) input.value = '';
            return;
        }
        const formData = new FormData();
        formData.append('file', file);
        const loading = document.getElementById('video-loading');
        const result = document.getElementById('video-result');
        const resultVideo = document.getElementById('result-video');
        const downloadBtn = document.getElementById('download-video-btn');
        loading.style.display = 'block';
        result.style.display = 'none';
        try {
            const response = await fetch('/predict/video', { method: 'POST', body: formData });
            if (!response.ok) throw new Error('Video processing failed');
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            resultVideo.src = url;
            downloadBtn.href = url;
            downloadBtn.download = `pred_${file.name}`;
            result.style.display = 'block';
        } catch (error) {
            console.error(error);
            alert('Lỗi xử lý video');
        } finally {
            loading.style.display = 'none';
            // Reset input to allow selecting the same file again
            if (input) input.value = '';
        }
    });
    
    // Initialize camera controls
    initializeCameraControls();
    
    console.log('✅ All components initialized - Merged results enabled');
}

// Initialize when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeAll);
} else {
    initializeAll();
}

