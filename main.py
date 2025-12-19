from fastapi import FastAPI, File, UploadFile, HTTPException, WebSocket
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from ultralytics import YOLO
import cv2
import os
import shutil
from typing import List
import uuid
import numpy as np
import time
import base64
from datetime import datetime

app = FastAPI(title="YOLO11m API", description="API for YOLO11m Object Detection")

def get_timestamp():
    """Generate timestamp for unique filenames"""
    return datetime.now().strftime("%Y%m%d_%H%M%S")

# Configuration
MODEL_PATH = "best.pt"
OUTPUT_DIR_IMG = "results_test"  # Directory to save result images
OUTPUT_DIR_VID = "results_video" # Directory to save result videos
CONFIDENCE = 0.15                 # Confidence threshold

# Ensure directories exist
os.makedirs(OUTPUT_DIR_IMG, exist_ok=True)
os.makedirs(OUTPUT_DIR_VID, exist_ok=True)

# Mount static files
app.mount("/static", StaticFiles(directory="static"), name="static")

# Load model
try:
    model = YOLO(MODEL_PATH)
except Exception as e:
    print(f"Warning: Could not load model at {MODEL_PATH}. Error: {e}")
    model = None

@app.get("/")
def read_root():
    return FileResponse('static/index.html')

@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            data = await websocket.receive_bytes()
            if not model:
                # If model is not loaded, just echo the image back or send error
                await websocket.send_bytes(data)
                continue

            # Convert bytes to numpy array
            nparr = np.frombuffer(data, np.uint8)
            img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

            # Run inference
            results = model.predict(
                source=img,
                conf=CONFIDENCE,
                save=False,
                verbose=False
            )

            # Process result
            r = results[0]
            annotated_frame = r.plot()

            # Encode back to jpg
            _, buffer = cv2.imencode('.jpg', annotated_frame)
            await websocket.send_bytes(buffer.tobytes())
            
    except Exception as e:
        print(f"WebSocket connection closed: {e}")

@app.websocket("/ws-with-stats")
async def websocket_with_stats_endpoint(websocket: WebSocket):
    """WebSocket endpoint that returns both image and performance stats"""
    await websocket.accept()
    
    frame_count = 0
    fps_start_time = time.time()
    current_fps = 0.0
    
    try:
        while True:
            data = await websocket.receive_bytes()
            
            if not model:
                await websocket.send_json({"error": "Model not loaded"})
                continue

            # Start timing
            start_time = time.time()
            
            # Convert bytes to numpy array
            nparr = np.frombuffer(data, np.uint8)
            img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
            
            if img is None:
                continue
                
            img_height, img_width = img.shape[:2]

            # Run inference
            results = model.predict(
                source=img,
                conf=CONFIDENCE,
                save=False,
                verbose=False
            )

            # Calculate inference time
            inference_time = (time.time() - start_time) * 1000  # ms

            # Process result
            r = results[0]
            annotated_frame = r.plot()
            
            # Count detections by class
            detections = []
            if r.boxes is not None and len(r.boxes) > 0:
                for box in r.boxes:
                    cls_id = int(box.cls[0])
                    cls_name = r.names[cls_id]
                    conf = float(box.conf[0])
                    detections.append({
                        "class": cls_name,
                        "confidence": round(conf * 100, 1)
                    })
            
            # Calculate FPS
            frame_count += 1
            elapsed = time.time() - fps_start_time
            if elapsed >= 1.0:
                current_fps = frame_count / elapsed
                frame_count = 0
                fps_start_time = time.time()

            # Encode image to base64
            _, buffer = cv2.imencode('.jpg', annotated_frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
            img_base64 = base64.b64encode(buffer).decode('utf-8')
            
            # Prepare stats
            stats = {
                "fps": round(current_fps, 1),
                "inference_ms": round(inference_time, 1),
                "detections_count": len(detections),
                "detections": detections[:10],  # Limit to top 10
                "resolution": f"{img_width}x{img_height}",
                "image": img_base64
            }
            
            await websocket.send_json(stats)
            
    except Exception as e:
        print(f"WebSocket (with stats) connection closed: {e}")

# Shared state for merged results from both cameras
camera_results = {
    "1": {"detections": [], "image": None, "timestamp": 0},
    "2": {"detections": [], "image": None, "timestamp": 0}
}

@app.websocket("/ws-merged")
async def websocket_merged_endpoint(websocket: WebSocket):
    """
    WebSocket endpoint nhận frame từ cả 2 camera, merge detections và trả về kết quả gộp chung.
    Frontend gửi JSON: {"camera_id": "1" hoặc "2", "image": base64_string}
    """
    await websocket.accept()
    
    frame_count = {"1": 0, "2": 0}
    fps_start_time = {"1": time.time(), "2": time.time()}
    current_fps = {"1": 0.0, "2": 0.0}
    
    try:
        while True:
            # Nhận JSON message với camera_id và image
            message = await websocket.receive_json()
            
            if not model:
                await websocket.send_json({"error": "Model not loaded"})
                continue
            
            camera_id = message.get("camera_id", "1")
            img_base64 = message.get("image", "")
            
            if not img_base64:
                continue
            
            # Decode base64 image
            try:
                img_bytes = base64.b64decode(img_base64.split(',')[1] if ',' in img_base64 else img_base64)
                nparr = np.frombuffer(img_bytes, np.uint8)
                img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
                
                if img is None:
                    continue
                    
                img_height, img_width = img.shape[:2]
            except Exception as e:
                print(f"Error decoding image from camera {camera_id}: {e}")
                continue
            
            # Start timing
            start_time = time.time()
            
            # Run inference
            results = model.predict(
                source=img,
                conf=CONFIDENCE,
                save=False,
                verbose=False
            )
            
            inference_time = (time.time() - start_time) * 1000  # ms
            
            # Process result
            r = results[0]
            annotated_frame = r.plot()
            
            # Extract detections
            detections = []
            if r.boxes is not None and len(r.boxes) > 0:
                for box in r.boxes:
                    cls_id = int(box.cls[0])
                    cls_name = r.names[cls_id]
                    conf = float(box.conf[0])
                    detections.append({
                        "class": cls_name,
                        "confidence": round(conf * 100, 1)
                    })
            
            # Update shared state for this camera
            _, buffer = cv2.imencode('.jpg', annotated_frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
            img_base64_result = base64.b64encode(buffer).decode('utf-8')
            
            camera_results[camera_id] = {
                "detections": detections,
                "image": img_base64_result,
                "timestamp": time.time(),
                "inference_ms": inference_time,
                "resolution": f"{img_width}x{img_height}"
            }
            
            # Calculate FPS for this camera
            frame_count[camera_id] += 1
            elapsed = time.time() - fps_start_time[camera_id]
            if elapsed >= 1.0:
                current_fps[camera_id] = frame_count[camera_id] / elapsed
                frame_count[camera_id] = 0
                fps_start_time[camera_id] = time.time()
            
            # Merge detections from both cameras
            all_detections = []
            merged_detections_dict = {}  # {class_name: [confidences]}
            
            for cam_id in ["1", "2"]:
                if camera_results[cam_id]["detections"]:
                    for det in camera_results[cam_id]["detections"]:
                        cls_name = det["class"]
                        conf = det["confidence"]
                        if cls_name not in merged_detections_dict:
                            merged_detections_dict[cls_name] = []
                        merged_detections_dict[cls_name].append(conf)
            
            # Create merged detections list (group by class, take max confidence)
            for cls_name, confidences in merged_detections_dict.items():
                all_detections.append({
                    "class": cls_name,
                    "confidence": round(max(confidences), 1),
                    "count": len(confidences)  # Số lần phát hiện từ cả 2 camera
                })
            
            # Sort by confidence descending
            all_detections.sort(key=lambda x: x["confidence"], reverse=True)
            
            # Prepare merged response
            merged_stats = {
                "camera_id": camera_id,
                "fps": round(current_fps[camera_id], 1),
                "inference_ms": round(inference_time, 1),
                "detections_count": len(detections),  # Detections từ camera hiện tại
                "detections": detections[:10],  # Detections từ camera hiện tại
                "resolution": f"{img_width}x{img_height}",
                "image": img_base64_result,  # Ảnh từ camera hiện tại
                # Merged results
                "merged": {
                    "total_detections": len(all_detections),
                    "detections": all_detections[:15],  # Top 15 merged detections
                    "cameras_active": [cam_id for cam_id in ["1", "2"] 
                                     if time.time() - camera_results[cam_id]["timestamp"] < 2.0]
                }
            }
            
            await websocket.send_json(merged_stats)
            
    except Exception as e:
        print(f"WebSocket (merged) connection closed: {e}")

@app.post("/predict/image")
async def predict_image(file: UploadFile = File(...)):
    if not model:
        raise HTTPException(status_code=500, detail="Model not loaded.")
    
    # Validate file type
    if not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="File must be an image.")

    # Save uploaded file temporarily
    temp_filename = f"temp_{uuid.uuid4()}_{file.filename}"
    with open(temp_filename, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    try:
        # Run inference
        results = model.predict(
            source=temp_filename,
            conf=CONFIDENCE,
            save=False,
            verbose=False
        )

        # Process result
        r = results[0]
        img_plot = r.plot()
        
        # Save result
        output_filename = f"pred_{file.filename}"
        output_path = os.path.join(OUTPUT_DIR_IMG, output_filename)
        cv2.imwrite(output_path, img_plot)

        return FileResponse(output_path, media_type="image/jpeg", filename=output_filename)

    finally:
        # Cleanup temp file
        if os.path.exists(temp_filename):
            os.remove(temp_filename)

@app.post("/predict/images")
async def predict_images(files: List[UploadFile] = File(...)):
    if not model:
        raise HTTPException(status_code=500, detail="Model not loaded.")

    processed_files = []
    timestamp = get_timestamp()
    
    print(f"📦 Batch processing started: {len(files)} files")
    
    for idx, file in enumerate(files):
        if not file.content_type.startswith("image/"):
            print(f"⚠️ Skipping non-image file: {file.filename}")
            continue # Skip non-images

        # Save uploaded file temporarily
        temp_filename = f"temp_{uuid.uuid4()}_{file.filename}"
        with open(temp_filename, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)

        try:
            print(f"🔄 Processing image {idx + 1}/{len(files)}: {file.filename}")
            
            results = model.predict(
                source=temp_filename,
                conf=CONFIDENCE,
                save=False,
                verbose=False
            )

            r = results[0]
            img_plot = r.plot()
            
            # Generate unique filename with timestamp
            file_ext = os.path.splitext(file.filename)[1] or ".jpg"
            base_name = os.path.splitext(file.filename)[0]
            output_filename = f"pred_{timestamp}_{idx+1}_{base_name}{file_ext}"
            output_path = os.path.join(OUTPUT_DIR_IMG, output_filename)
            
            # Save the processed image
            success = cv2.imwrite(output_path, img_plot)
            
            if success:
                print(f"✅ Saved: {output_path}")
                processed_files.append(output_path)
            else:
                print(f"❌ Failed to save: {output_path}")
                raise Exception(f"Failed to save image to {output_path}")

        except Exception as e:
            print(f"❌ Error processing {file.filename}: {e}")
            # Continue with next file instead of failing completely
            continue
            
        finally:
             if os.path.exists(temp_filename):
                os.remove(temp_filename)

    print(f"✅ Batch processing completed: {len(processed_files)}/{len(files)} images saved to {OUTPUT_DIR_IMG}")
    return {"message": f"Processed {len(processed_files)} images.", "results_dir": OUTPUT_DIR_IMG, "files": processed_files}

@app.post("/predict/video")
async def predict_video(file: UploadFile = File(...)):
    if not model:
        raise HTTPException(status_code=500, detail="Model not loaded.")
    
    # Save uploaded video
    temp_filename = f"temp_{uuid.uuid4()}_{file.filename}"
    with open(temp_filename, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)
        
    try:
        # Run inference
        run_name = f"run_{uuid.uuid4().hex[:8]}"
        
        model.predict(
            source=temp_filename,
            conf=CONFIDENCE,
            save=True,
            project=OUTPUT_DIR_VID,
            name=run_name,
            verbose=False,
            imgsz=640
        )
        
        # Find the output video
        output_dir = os.path.join(OUTPUT_DIR_VID, run_name)
        video_files = [f for f in os.listdir(output_dir) if f.endswith(('.mp4', '.avi', '.mkv', '.mov'))]
        
        if not video_files:
             raise HTTPException(status_code=500, detail="Video processing failed to produce output.")
             
        output_video_path = os.path.join(output_dir, video_files[0])
        
        return FileResponse(output_video_path, media_type="video/mp4", filename=f"pred_{file.filename}")

    finally:
        if os.path.exists(temp_filename):
            os.remove(temp_filename)
