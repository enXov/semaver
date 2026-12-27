pub const SYNTHETIC_DEPOT_KEY: &str =
    "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn encode_varint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let mut byte = (v & 0x7F) as u8;
        v >>= 7;
        if v != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if v == 0 {
            break;
        }
    }
}

fn push_varint_field(field: u32, val: u64, out: &mut Vec<u8>) {
    encode_varint(u64::from(field) << 3, out);
    encode_varint(val, out);
}

fn push_bytes_field(field: u32, data: &[u8], out: &mut Vec<u8>) {
    encode_varint((u64::from(field) << 3) | 2, out);
    encode_varint(data.len() as u64, out);
    out.extend_from_slice(data);
}

fn push_fixed32_field(field: u32, val: u32, out: &mut Vec<u8>) {
    encode_varint((u64::from(field) << 3) | 5, out);
    out.extend_from_slice(&val.to_le_bytes());
}

pub fn synthetic_manifest_bytes(depot_id: u32, manifest_gid: u64) -> Vec<u8> {
    let mut chunk = Vec::new();
    push_bytes_field(1, &[0x33; 20], &mut chunk);
    push_fixed32_field(2, 0x1234_5678, &mut chunk);
    push_varint_field(3, 0, &mut chunk);
    push_varint_field(4, 1024, &mut chunk);
    push_varint_field(5, 512, &mut chunk);

    let mut file_mapping = Vec::new();
    push_bytes_field(1, b"game.bin", &mut file_mapping);
    push_varint_field(2, 1024, &mut file_mapping);
    push_varint_field(3, 0, &mut file_mapping);
    push_bytes_field(4, &[0x11; 20], &mut file_mapping);
    push_bytes_field(5, &[0x22; 20], &mut file_mapping);
    push_bytes_field(6, &chunk, &mut file_mapping);

    let mut payload = Vec::new();
    push_bytes_field(1, &file_mapping, &mut payload);

    let mut metadata = Vec::new();
    push_varint_field(1, u64::from(depot_id), &mut metadata);
    push_varint_field(2, manifest_gid, &mut metadata);
    push_varint_field(3, 1_700_000_000, &mut metadata);
    push_varint_field(4, 0, &mut metadata);
    push_varint_field(5, 1024, &mut metadata);
    push_varint_field(6, 512, &mut metadata);
    push_varint_field(7, 1, &mut metadata);
    push_varint_field(8, 0, &mut metadata);
    push_varint_field(9, 0, &mut metadata);

    let mut out = Vec::new();
    out.extend_from_slice(&0x71F6_17D0_u32.to_le_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&payload);
    out.extend_from_slice(&0x1F48_12BE_u32.to_le_bytes());
    out.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    out.extend_from_slice(&metadata);
    out.extend_from_slice(&0x1B81_B817_u32.to_le_bytes());
    out.extend_from_slice(&0_u32.to_le_bytes());
    out.extend_from_slice(&0x32C4_15AB_u32.to_le_bytes());
    out
}
