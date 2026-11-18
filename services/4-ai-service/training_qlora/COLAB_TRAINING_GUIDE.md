# HƯỚNG DẪN HUẤN LUYỆN TINH CHỈNH QLoRA CHO SPORTY AI (QWEN2.5-3B)
## Dành cho Google Colab T4 GPU (16GB VRAM Miễn Phí)

Tài liệu này hướng dẫn chi tiết quy trình tinh chỉnh mô hình **Qwen2.5-3B-Instruct** cho bài toán Trợ lý AI Đặt sân Thể thao SPORTY bằng kỹ thuật **QLoRA 4-bit NF4**, sau đó chuyển đổi sang định dạng **GGUF Q4_K_M** để nạp ngược vào Ollama trên máy trạm cục bộ.

---

### 1. Chuẩn bị Môi trường Google Colab
1. Mở [Google Colab](https://colab.research.google.com/).
2. Vào **Runtime** > **Change runtime type** > Chọn **T4 GPU** (16GB VRAM) > Bấm **Save**.
3. Kiểm tra GPU:
   ```bash
   !nvidia-smi
   ```

---

### 2. Cài đặt các thư viện MLOps & LLM cần thiết
Chạy ô lệnh sau trên Colab:
```bash
!pip install -q -U torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu121
!pip install -q -U transformers datasets peft trl bitsandbytes accelerate sentencepiece
```

---

### 3. Tải Dữ liệu Huấn luyện & Mã nguồn
Tải tệp dữ liệu đã tuyển chọn `sporty_qwen25_sft_1000.jsonl` và kịch bản `train_qwen25_3b_qlora.py` lên thư mục làm việc của Colab (`/content/`):
```bash
# Hoặc clone từ repository nếu có:
# !git clone -b Truong_Minh_Sang https://github.com/your-repo/Sports_Booking.git
```

Kiểm tra kiểm định dữ liệu trước khi train:
```bash
!python train_qwen25_3b_qlora.py --dataset sporty_qwen25_sft_1000.jsonl --dry-run
```

---

### 4. Bắt đầu Quá trình Huấn luyện QLoRA
Chạy lệnh huấn luyện với 3 epochs và batch size tối ưu cho T4 GPU:
```bash
!python train_qwen25_3b_qlora.py \
    --dataset sporty_qwen25_sft_1000.jsonl \
    --output-dir ./output_qlora \
    --epochs 3 \
    --lr 2e-4
```
*Thời gian dự kiến*: Khoảng **25 - 35 phút** trên 1.000 mẫu hội thoại chuẩn ChatML.
LoRA Adapter hoàn thiện sẽ được lưu tại: `./output_qlora/final_adapter`.

---

### 5. Hợp nhất LoRA Adapter & Xuất định dạng GGUF Q4_K_M
Sau khi huấn luyện xong, chạy đoạn mã sau để merge trọng số LoRA vào mô hình gốc và lượng tử hóa sang GGUF:

```python
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import PeftModel

base_model_name = "Qwen/Qwen2.5-3B-Instruct"
adapter_dir = "./output_qlora/final_adapter"
merged_dir = "./sporty_qwen25_merged"

# 1. Nạp và merge adapter
base_model = AutoModelForCausalLM.from_pretrained(
    base_model_name,
    torch_dtype=torch.float16,
    device_map="cpu"
)
tokenizer = AutoTokenizer.from_pretrained(base_model_name)
model = PeftModel.from_pretrained(base_model, adapter_dir)
merged_model = model.merge_and_unload()

merged_model.save_pretrained(merged_dir)
tokenizer.save_pretrained(merged_dir)
print("[*] Đã hợp nhất mô hình thành công tại:", merged_dir)
```

Chuyển đổi sang GGUF bằng `llama.cpp`:
```bash
!git clone https://github.com/ggerganov/llama.cpp
!pip install -r llama.cpp/requirements.txt
!python llama.cpp/convert_hf_to_gguf.py ./sporty_qwen25_merged --outfile sporty-qwen25-3b.fp16.gguf

# Biên dịch llama.cpp để lượng tử hóa Q4_K_M
!cd llama.cpp && make llama-quantize
!./llama.cpp/llama-quantize sporty-qwen25-3b.fp16.gguf sporty-qwen25-3b-q4_k_m.gguf Q4_K_M
```

---

### 6. Tải về Máy Trạm và Nạp vào Ollama Cục Bộ
1. Tải tệp `sporty-qwen25-3b-q4_k_m.gguf` về thư mục:
   `D:\doancosothue\Sports_Booking\services\4-ai-service\training_qlora\`
2. Chạy kịch bản tự động đăng ký model vào Ollama:
   ```bash
   py services/4-ai-service/training_qlora/register_finetuned_ollama.py
   ```
3. Khởi động kiểm thử mô hình mới:
   ```bash
   ollama run sporty-booking-agent:finetuned "Cáp kèo đá banh sân 5 tối nay ở Quận 1 với em"
   ```
Mô hình đã tinh chỉnh sẽ tự động sinh suy luận `<thought>` CoT, hiểu sâu sắc từ lóng thể thao Việt Nam và gọi đúng cú pháp MCP Tool!
