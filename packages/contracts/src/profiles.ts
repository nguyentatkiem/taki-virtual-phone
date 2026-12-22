export type DeviceProfileCategory = "phone" | "compact" | "foldable" | "tablet" | "gaming";

export interface DeviceProfilePreset {
  id: string;
  name: string;
  category: DeviceProfileCategory;
  manufacturer: string;
  width: number;
  height: number;
  dpi: number;
  ramMb: number;
  cpuCores: number;
  diskGb: number;
  foldable?: {
    hingeAngles: string;
    foldedWidth: number;
    foldedHeight: number;
  };
  notes: string;
}

/**
 * 27 hồ sơ cấu hình phần cứng & màn hình QA chuẩn Android AVD (config.ini chính thống).
 * Không vá ramdisk hay giả mạo chứng thực phần cứng Play Integrity.
 */
export const DEVICE_PROFILES_27: DeviceProfilePreset[] = [
  // --- PHONE (11) ---
  { id: "pixel_9_pro", name: "Pixel 9 Pro", category: "phone", manufacturer: "Google", width: 1280, height: 2856, dpi: 495, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Flagship màn hình độ phân giải cao" },
  { id: "pixel_8", name: "Pixel 8", category: "phone", manufacturer: "Google", width: 1080, height: 2400, dpi: 420, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Chuẩn Android tham chiếu 20:9" },
  { id: "pixel_7a", name: "Pixel 7a", category: "phone", manufacturer: "Google", width: 1080, height: 2400, dpi: 420, ramMb: 4096, cpuCores: 4, diskGb: 6, notes: "Phân khúc tầm trung Google" },
  { id: "galaxy_s24_ultra", name: "Galaxy S24 Ultra", category: "phone", manufacturer: "Samsung", width: 1440, height: 3120, dpi: 505, ramMb: 6144, cpuCores: 4, diskGb: 10, notes: "Màn hình QHD+ cỡ lớn" },
  { id: "galaxy_s24", name: "Galaxy S24", category: "phone", manufacturer: "Samsung", width: 1080, height: 2340, dpi: 420, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Tỷ lệ 19.5:9 phổ biến" },
  { id: "galaxy_s23", name: "Galaxy S23", category: "phone", manufacturer: "Samsung", width: 1080, height: 2340, dpi: 425, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Phổ biến cho kiểm thử thương mại" },
  { id: "galaxy_a55", name: "Galaxy A55", category: "phone", manufacturer: "Samsung", width: 1080, height: 2340, dpi: 390, ramMb: 4096, cpuCores: 4, diskGb: 6, notes: "Tầm trung phổ biến tại Việt Nam" },
  { id: "xiaomi_14", name: "Xiaomi 14", category: "phone", manufacturer: "Xiaomi", width: 1200, height: 2670, dpi: 460, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Màn hình 1.5K" },
  { id: "oneplus_12", name: "OnePlus 12", category: "phone", manufacturer: "OnePlus", width: 1440, height: 3168, dpi: 510, ramMb: 6144, cpuCores: 4, diskGb: 10, notes: "Màn hình QHD+ 19.8:9" },
  { id: "xperia_1_v", name: "Xperia 1 V", category: "phone", manufacturer: "Sony", width: 1096, height: 2560, dpi: 440, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Tỷ lệ màn hình dài 21:9" },
  { id: "oppo_find_x7", name: "OPPO Find X7", category: "phone", manufacturer: "OPPO", width: 1264, height: 2780, dpi: 450, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Màn hình cao độ nét 1.5K" },

  // --- COMPACT (4) ---
  { id: "compact_qa_720p", name: "Compact QA 720p", category: "compact", manufacturer: "TAKI", width: 720, height: 1280, dpi: 320, ramMb: 2048, cpuCores: 2, diskGb: 4, notes: "Nhẹ nhất, tối ưu chạy nhiều máy song song" },
  { id: "pixel_8a_compact", name: "Pixel 8a", category: "compact", manufacturer: "Google", width: 1080, height: 2400, dpi: 430, ramMb: 3072, cpuCores: 4, diskGb: 6, notes: "Nhỏ gọn 6.1 inch" },
  { id: "zenfone_10", name: "Zenfone 10", category: "compact", manufacturer: "ASUS", width: 1080, height: 2400, dpi: 445, ramMb: 4096, cpuCores: 4, diskGb: 6, notes: "Màn hình nhỏ 5.9 inch" },
  { id: "galaxy_a15", name: "Galaxy A15", category: "compact", manufacturer: "Samsung", width: 1080, height: 2340, dpi: 396, ramMb: 3072, cpuCores: 2, diskGb: 4, notes: "Thiết bị phổ thông cấu hình nhẹ" },

  // --- FOLDABLE (4) ---
  {
    id: "pixel_9_pro_fold",
    name: "Pixel 9 Pro Fold",
    category: "foldable",
    manufacturer: "Google",
    width: 2076,
    height: 2152,
    dpi: 373,
    ramMb: 6144,
    cpuCores: 4,
    diskGb: 10,
    foldable: { hingeAngles: "0-180", foldedWidth: 1080, foldedHeight: 2424 },
    notes: "Máy gập ngang chuẩn AVD hinge",
  },
  {
    id: "galaxy_z_fold6",
    name: "Galaxy Z Fold6",
    category: "foldable",
    manufacturer: "Samsung",
    width: 1856,
    height: 2160,
    dpi: 374,
    ramMb: 6144,
    cpuCores: 4,
    diskGb: 10,
    foldable: { hingeAngles: "0-180", foldedWidth: 968, foldedHeight: 2376 },
    notes: "Kiểm thử bố cục 2 cột khi mở rộng",
  },
  {
    id: "galaxy_z_flip6",
    name: "Galaxy Z Flip6",
    category: "foldable",
    manufacturer: "Samsung",
    width: 1080,
    height: 2640,
    dpi: 425,
    ramMb: 4096,
    cpuCores: 4,
    diskGb: 8,
    foldable: { hingeAngles: "0-180", foldedWidth: 720, foldedHeight: 748 },
    notes: "Máy gập vỏ sò tỷ lệ 22:9",
  },
  {
    id: "oneplus_open",
    name: "OnePlus Open",
    category: "foldable",
    manufacturer: "OnePlus",
    width: 2268,
    height: 2440,
    dpi: 426,
    ramMb: 6144,
    cpuCores: 4,
    diskGb: 10,
    foldable: { hingeAngles: "0-180", foldedWidth: 1116, foldedHeight: 2484 },
    notes: "Máy gập màn hình gần vuông",
  },

  // --- TABLET (4) ---
  { id: "pixel_tablet", name: "Pixel Tablet", category: "tablet", manufacturer: "Google", width: 2560, height: 1600, dpi: 276, ramMb: 4096, cpuCores: 4, diskGb: 10, notes: "Máy tính bảng 11 inch ngang" },
  { id: "galaxy_tab_s9", name: "Galaxy Tab S9", category: "tablet", manufacturer: "Samsung", width: 2560, height: 1600, dpi: 274, ramMb: 6144, cpuCores: 4, diskGb: 10, notes: "Tablet 16:10 độ phân giải cao" },
  { id: "xiaomi_pad_6", name: "Xiaomi Pad 6", category: "tablet", manufacturer: "Xiaomi", width: 2880, height: 1800, dpi: 309, ramMb: 4096, cpuCores: 4, diskGb: 8, notes: "Tablet màn hình 2.8K" },
  { id: "tablet_10_qa", name: "Android Tablet 10\" QA", category: "tablet", manufacturer: "TAKI", width: 1280, height: 800, dpi: 213, ramMb: 3072, cpuCores: 4, diskGb: 6, notes: "Tablet nhẹ kiểm thử bố cục ngang" },

  // --- GAMING & VERTICAL APP (4) ---
  { id: "vertical_app_720x1600", name: "Ứng dụng dọc chuẩn 720×1600", category: "gaming", manufacturer: "TAKI", width: 720, height: 1600, dpi: 320, ramMb: 4096, cpuCores: 4, diskGb: 6, notes: "Tối ưu cho TikTok, Shopee, Zalo, Reels" },
  { id: "rog_phone_8", name: "ROG Phone 8", category: "gaming", manufacturer: "ASUS", width: 1080, height: 2400, dpi: 395, ramMb: 6144, cpuCores: 6, diskGb: 12, notes: "Cấu hình cao 6 vCPU / 6 GB RAM" },
  { id: "redmagic_9_pro", name: "RedMagic 9 Pro", category: "gaming", manufacturer: "Nubia", width: 1116, height: 2480, dpi: 400, ramMb: 6144, cpuCores: 6, diskGb: 12, notes: "Màn hình tràn viền hiệu năng cao" },
  { id: "poco_f6_pro", name: "POCO F6 Pro", category: "gaming", manufacturer: "Xiaomi", width: 1440, height: 3200, dpi: 526, ramMb: 6144, cpuCores: 4, diskGb: 10, notes: "Màn hình 2K mật độ điểm ảnh cao" },
];

export function getDeviceProfileById(id: string): DeviceProfilePreset | undefined {
  return DEVICE_PROFILES_27.find((p) => p.id === id);
}

export function pickRandomDeviceProfile(category?: DeviceProfileCategory): DeviceProfilePreset {
  const pool = category ? DEVICE_PROFILES_27.filter((p) => p.category === category) : DEVICE_PROFILES_27;
  const list = pool.length > 0 ? pool : DEVICE_PROFILES_27;
  return list[Math.floor(Math.random() * list.length)];
}
