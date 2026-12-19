package dev.rosebutton.apk.bridge

import java.io.ByteArrayOutputStream

object AmrMediaFixtures {
    val allKindsBundledJson: String = """
        {
          "schemaVersion": 2,
          "source": {"catalogVersion": "all-kinds-v1", "generatedAt": "2026-12-19T00:00:00Z"},
          "defaultModel": "img-1",
          "models": [
            {
              "id": "img-1",
              "kind": "image",
              "name": "Image One",
              "entitled": true,
              "price": "${'$'}0.02 / image",
              "priceTiers": [{"label": "low", "usd": 0.02}, {"label": "high", "usd": 0.05}],
              "maxFileBytes": 31457280,
              "maxInputImages": 4,
              "sizes": ["1K"],
              "defaultPair": "1:1@1K",
              "pairs": {"1K": ["1:1", "16:9"]},
              "editPairsOmitted": [],
              "options": {"quality": {"enum": ["low", "high"], "default": "low"}},
              "editExtraOptions": {}
            },
            {
              "id": "vid-1",
              "kind": "video",
              "name": "Video One",
              "entitled": true,
              "description": "video model",
              "pricing": {
                "display": "${'$'}0.08 / second",
                "unit": "per_second",
                "tiers": [{"label": "1080p", "rate_usd": 0.08}]
              },
              "limits": {
                "max_file_bytes": 31457280,
                "allowed_mime_types": ["image/png", "image/jpeg", "image/webp"],
                "by_modality": {
                  "image": {"max_file_bytes": 10485760, "allowed_mime_types": ["image/png", "image/jpeg", "image/webp"]}
                }
              },
              "capabilities": {
                "max_input_images": 4,
                "max_input_videos": 2,
                "max_input_audios": 2,
                "max_total_inputs": 6,
                "durations": {"values": [4, 5, 6, 7, 8, 9, 10], "default": 5},
                "resolutions": {"values": ["1080p"], "default": "1080p"},
                "ratios": {"values": ["16:9", "9:16", "1:1"], "default": "16:9"}
              },
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/videos/tasks",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "prompt"],
                    "properties": {
                      "model": {"type": "string", "const": "vid-1"},
                      "prompt": {"type": "string", "minLength": 1, "maxLength": 500},
                      "images": {
                        "type": "array",
                        "maxItems": 4,
                        "items": {
                          "type": "object",
                          "required": ["asset_id"],
                          "properties": {
                            "asset_id": {"type": "string", "minLength": 1},
                            "role": {"type": "string", "enum": ["first_frame", "last_frame", "reference"]}
                          }
                        }
                      },
                      "videos": {
                        "type": "array",
                        "maxItems": 2,
                        "items": {"type": "object", "required": ["asset_id"], "properties": {"asset_id": {"type": "string", "minLength": 1}}}
                      },
                      "audios": {
                        "type": "array",
                        "maxItems": 2,
                        "items": {"type": "object", "required": ["asset_id"], "properties": {"asset_id": {"type": "string", "minLength": 1}}}
                      },
                      "ratio": {"type": "string", "enum": ["16:9", "9:16", "1:1"]},
                      "duration": {"type": "integer", "enum": [4, 5, 6, 7, 8, 9, 10], "default": 5},
                      "resolution": {"type": "string", "enum": ["1080p"]},
                      "generate_audio": {"type": "boolean"},
                      "omni_reference_task_type": {"type": "string", "enum": ["auto", "reference", "edit", "extend"]},
                      "watermark": {"type": "boolean"},
                      "output_format": {"type": "string", "enum": ["mp4", "mov"]}
                    }
                  }
                },
                {"method": "GET", "path": "/api/v1/media/videos/tasks/{taskId}"},
                {"method": "GET", "path": "/api/v1/media/videos/tasks/{taskId}/content"}
              ]
            },
            {
              "id": "vid-role",
              "kind": "video",
              "name": "Video Frames Only",
              "entitled": true,
              "pricing": {"display": "${'$'}0.10 / second", "unit": "per_second", "tiers": []},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/videos/tasks",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "prompt"],
                    "properties": {
                      "model": {"type": "string", "const": "vid-role"},
                      "prompt": {"type": "string", "minLength": 1},
                      "images": {
                        "type": "array",
                        "maxItems": 2,
                        "items": {
                          "type": "object",
                          "required": ["asset_id"],
                          "properties": {
                            "asset_id": {"type": "string", "minLength": 1},
                            "role": {"type": "string", "enum": ["first_frame", "last_frame"]}
                          }
                        }
                      }
                    }
                  }
                }
              ]
            },
            {
              "id": "aud-speech",
              "kind": "audio_speech",
              "name": "Speech One",
              "entitled": true,
              "pricing": {"display": "${'$'}0.03 / 1K characters", "unit": "per_1000_characters", "tiers": []},
              "limits": {"max_prompt_length": 1024},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/audio/speech",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "voice", "parameters"],
                    "properties": {
                      "model": {"type": "string", "const": "aud-speech"},
                      "voice": {"type": "string", "enum": ["en-voice", "zh-voice"]},
                      "parameters": {
                        "type": "object",
                        "required": ["text"],
                        "properties": {
                          "text": {"type": "string", "minLength": 1},
                          "audio_params": {
                            "type": "object",
                            "properties": {
                              "format": {"type": "string", "enum": ["mp3", "wav", "pcm", "ogg_opus"], "default": "mp3"},
                              "sample_rate": {"type": "integer", "enum": [24000, 48000]},
                              "speech_rate": {"type": "integer", "minimum": -50, "maximum": 100}
                            }
                          }
                        }
                      }
                    }
                  }
                },
                {"method": "GET", "path": "/api/v1/media/audio/tasks/{taskId}"}
              ]
            },
            {
              "id": "aud-music",
              "kind": "audio_music",
              "name": "Music One",
              "entitled": true,
              "pricing": {"display": "${'$'}0.15 / minute", "unit": "per_audio_minute", "tiers": []},
              "limits": {"max_prompt_length": 2000},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/audio/music",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "parameters"],
                    "properties": {
                      "model": {"type": "string", "const": "aud-music"},
                      "parameters": {
                        "type": "object",
                        "required": ["prompt"],
                        "properties": {
                          "prompt": {"type": "string", "minLength": 1},
                          "music_length_ms": {"type": "integer", "minimum": 10000, "maximum": 300000},
                          "force_instrumental": {"type": "boolean"}
                        }
                      }
                    }
                  }
                }
              ]
            },
            {
              "id": "aud-sfx",
              "kind": "audio_sound_effects",
              "name": "SFX One",
              "entitled": true,
              "pricing": {"display": "${'$'}0.000165 / credit", "unit": "per_provider_credit", "tiers": []},
              "limits": {"max_prompt_length": 450},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/audio/sound-effects",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "parameters"],
                    "properties": {
                      "model": {"type": "string", "const": "aud-sfx"},
                      "parameters": {
                        "type": "object",
                        "required": ["text"],
                        "properties": {
                          "text": {"type": "string", "minLength": 1},
                          "loop": {"type": "boolean"},
                          "duration_seconds": {"type": "number"},
                          "prompt_influence": {"type": "number"},
                          "output_format": {"type": "string"},
                          "enable_logging": {"type": "boolean"}
                        }
                      }
                    }
                  }
                }
              ]
            },
            {
              "id": "aud-gen",
              "kind": "audio_generations",
              "name": "Seed Audio",
              "entitled": true,
              "pricing": {"display": "${'$'}0.05–${'$'}0.9 / minute", "unit": "per_audio_minute", "tiers": []},
              "capabilities": {"modes": ["text", "reference_image", "reference_audio", "reference_video", "separate_audio", "dubbing_video"], "max_voice_references": 6},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/audio/generations",
                  "input_schema": {
                    "type": "object",
                    "required": ["model"],
                    "properties": {
                      "model": {"type": "string", "const": "aud-gen"},
                      "prompt": {"type": "string", "minLength": 1, "maxLength": 12000},
                      "reference_image_asset_id": {"type": "string", "minLength": 1},
                      "reference_audio_asset_ids": {"type": "array", "minItems": 1, "maxItems": 6, "items": {"type": "string", "minLength": 1}},
                      "reference_speakers": {"type": "array", "minItems": 1, "maxItems": 6, "items": {"type": "string", "minLength": 1}},
                      "reference_video_asset_id": {"type": "string", "minLength": 1},
                      "dubbing_video_asset_id": {"type": "string", "minLength": 1},
                      "separate_audio_asset_id": {"type": "string", "minLength": 1},
                      "output_format": {"type": "string", "enum": ["wav", "mp3", "ogg_opus", "pcm"], "default": "wav"},
                      "include": {"type": "array", "maxItems": 8, "items": {"type": "string", "enum": ["video_url", "subtitles.srt", "subtitles.jsonl", "subtitles_source.srt", "subtitles_source.jsonl"]}},
                      "audio_config": {
                        "type": "object",
                        "additionalProperties": false,
                        "properties": {
                          "speech_rate": {"type": "integer", "minimum": -50, "maximum": 100},
                          "loudness_rate": {"type": "integer", "minimum": -50, "maximum": 100},
                          "pitch_rate": {"type": "integer", "minimum": -12, "maximum": 12},
                          "sample_rate": {"type": "integer", "enum": [8000, 16000, 24000, 32000, 44100, 48000]}
                        }
                      },
                      "dubbing_config": {
                        "type": "object",
                        "required": ["target_language"],
                        "properties": {
                          "target_language": {"type": "string", "enum": ["zh", "en"]},
                          "dialogue_enhancement": {"type": "string", "enum": ["off", "low", "medium", "high"]}
                        }
                      },
                      "parameters": {"type": "object", "additionalProperties": {}}
                    }
                  }
                },
                {"method": "GET", "path": "/api/v1/media/audio/tasks/{taskId}"},
                {"method": "GET", "path": "/api/v1/media/assets/{assetId}/content"}
              ]
            },
            {
              "id": "model-3d",
              "kind": "3d_generations",
              "name": "3D One",
              "entitled": true,
              "pricing": {"display": "${'$'}0.8 / task", "unit": "per_task", "tiers": []},
              "limits": {"max_prompt_length": 1024},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/3d/tasks",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "operation"],
                    "properties": {
                      "model": {"type": "string", "const": "model-3d"},
                      "operation": {"type": "string", "minLength": 1, "enum": ["text_to_model", "image_to_model", "motion", "format"]},
                      "prompt": {"type": "string", "maxLength": 128},
                      "image_asset_ids": {"type": "array", "items": {"type": "string", "minLength": 1}},
                      "parameters": {
                        "type": "object",
                        "additionalProperties": false,
                        "properties": {
                          "face_limit": {"type": "integer", "minimum": 1},
                          "result_format": {"type": "string", "enum": ["STL", "USDZ", "FBX", "OBJ", "GLB"]},
                          "format": {"type": "string", "enum": ["MP4", "GIF"]},
                          "style": {"type": "string", "enum": ["qinghuaci", "clay"]}
                        }
                      }
                    },
                    "allOf": [
                      {
                        "if": {"properties": {"operation": {"const": "text_to_model"}}},
                        "then": {"required": ["prompt"]}
                      }
                    ]
                  }
                },
                {"method": "GET", "path": "/api/v1/media/3d/tasks/{taskId}"},
                {"method": "GET", "path": "/api/v1/media/3d/tasks/{taskId}/content"}
              ]
            },
            {
              "id": "model-world",
              "kind": "world_generations",
              "name": "World One",
              "entitled": true,
              "pricing": {"display": "${'$'}1 / task", "unit": "per_task", "tiers": []},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/worlds/tasks",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "operation"],
                    "properties": {
                      "model": {"type": "string", "const": "model-world"},
                      "operation": {"type": "string", "minLength": 1, "enum": ["atlasGenerate", "splats2Mesh"]},
                      "prompt": {"type": "string"},
                      "image_asset_ids": {"type": "array", "items": {"type": "string", "minLength": 1}},
                      "parameters": {
                        "type": "object",
                        "additionalProperties": false,
                        "properties": {
                          "seed": {"type": "integer", "minimum": 0},
                          "returnDepth": {"type": "boolean"}
                        }
                      }
                    }
                  }
                },
                {"method": "GET", "path": "/api/v1/media/worlds/tasks/{taskId}"},
                {"method": "GET", "path": "/api/v1/media/worlds/tasks/{taskId}/content"}
              ]
            }
          ]
        }
    """.trimIndent()

    val r16LikeBundledJson: String = """
        {
          "schemaVersion": 2,
          "source": {"catalogVersion": "r16-v1", "generatedAt": "2026-12-19T00:20:22Z"},
          "models": [
            {
              "id": "magi-2",
              "kind": "video",
              "name": "Magi-2",
              "entitled": true,
              "endpoints": [
                "/api/v1/media/videos/tasks",
                "/api/v1/media/videos/tasks/{taskId}",
                "/api/v1/media/videos/tasks/{taskId}/content"
              ],
              "endpoint_details": [
                {
                  "path": "/api/v1/media/videos/tasks",
                  "parameters": [
                    {"path": "model", "required": true, "type": "string", "const": "magi-2"},
                    {"path": "prompt", "required": true, "type": "string", "minLength": 1},
                    {"path": "images", "required": false, "type": "array", "maxItems": 10},
                    {"path": "images[].asset_id", "required": true, "type": "string", "minLength": 1},
                    {"path": "images[].role", "required": false, "type": "string", "enum": ["first_frame", "last_frame", "reference"]},
                    {"path": "ratio", "required": false, "type": "string", "enum": ["16:9", "9:16"]},
                    {"path": "duration", "required": false, "type": "integer", "enum": [4, 5, 6, 7, 8, 9, 10], "default": 5},
                    {"path": "resolution", "required": false, "type": "string", "enum": ["1080p"]},
                    {"path": "generate_audio", "required": false, "type": "boolean", "enum": [true], "default": true}
                  ]
                }
              ],
              "capabilities": {
                "max_input_images": 10,
                "durations": {"values": [5, 4, 6, 7, 8, 9, 10], "default": 5},
                "resolutions": {"values": ["1080p"], "default": "1080p"},
                "ratios": {"values": ["16:9", "9:16"], "default": "16:9"}
              },
              "limits": {"max_file_bytes": 31457280, "allowed_mime_types": ["image/png", "image/jpeg", "image/webp"]},
              "pricing_public": {"display": "${'$'}0.08 / second", "unit": "per_second", "tiers": [{"label": "1080p", "rate_usd": 0.08}]},
              "voices": [],
              "description": "magi"
            }
          ]
        }
    """.trimIndent()

    val publicAllKindsJson: String = """
        {
          "catalog_version": "pub-all",
          "generated_at": "2026-12-19T00:00:00Z",
          "models": [
            {"model": "i", "kind": "image", "endpoints": [{"method": "POST", "path": "/api/v1/media/images/generations", "input_schema": {"properties": {"model": {"const": "i"}, "prompt": {"type": "string", "minLength": 1}}}}]},
            {"model": "v", "kind": "video", "endpoints": [{"method": "POST", "path": "/api/v1/media/videos/tasks", "input_schema": {"properties": {"model": {"const": "v"}, "prompt": {"type": "string", "minLength": 1}}}}]},
            {"model": "s", "kind": "audio_speech", "endpoints": [{"method": "POST", "path": "/api/v1/media/audio/speech", "input_schema": {"properties": {"model": {"const": "s"}, "voice": {"enum": ["v1"]}, "parameters": {"type": "object", "properties": {"text": {"type": "string", "minLength": 1}}}}}}]},
            {"model": "m", "kind": "audio_music", "endpoints": [{"method": "POST", "path": "/api/v1/media/audio/music", "input_schema": {"properties": {"model": {"const": "m"}, "parameters": {"type": "object", "properties": {"prompt": {"type": "string", "minLength": 1}}}}}}]},
            {"model": "f", "kind": "audio_sound_effects", "endpoints": [{"method": "POST", "path": "/api/v1/media/audio/sound-effects", "input_schema": {"properties": {"model": {"const": "f"}, "parameters": {"type": "object", "properties": {"text": {"type": "string", "minLength": 1}}}}}}]},
            {"model": "g", "kind": "audio_generations", "endpoints": [{"method": "POST", "path": "/api/v1/media/audio/generations", "input_schema": {"properties": {"model": {"const": "g"}, "prompt": {"type": "string"}}}}]},
            {"model": "t", "kind": "3d", "endpoints": [{"method": "POST", "path": "/api/v1/media/3d/tasks", "input_schema": {"properties": {"model": {"const": "t"}, "operation": {"enum": ["text_to_model"]}}}}]},
            {"model": "w", "kind": "world", "endpoints": [{"method": "POST", "path": "/api/v1/media/worlds/tasks", "input_schema": {"properties": {"model": {"const": "w"}, "operation": {"enum": ["atlasGenerate"]}}}}]}
          ]
        }
    """.trimIndent()

    fun catalog(): OpenDesignCatalog = OpenDesignCatalog.parseBundled(allKindsBundledJson)

    fun pngBytes(width: Int = 16, height: Int = 12): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
        out.write(byteArrayOf(0, 0, 0, 13, 'I'.code.toByte(), 'H'.code.toByte(), 'D'.code.toByte(), 'R'.code.toByte()))
        out.write(
            byteArrayOf(
                (width ushr 24).toByte(), (width ushr 16).toByte(), (width ushr 8).toByte(), width.toByte(),
                (height ushr 24).toByte(), (height ushr 16).toByte(), (height ushr 8).toByte(), height.toByte(),
                8, 6, 0, 0, 0,
            ),
        )
        out.write(byteArrayOf(0, 0, 0, 0, 'I'.code.toByte(), 'E'.code.toByte(), 'N'.code.toByte(), 'D'.code.toByte(), 0xAE.toByte(), 0x42, 0x60, 0x82.toByte()))
        return out.toByteArray()
    }

    fun mp4Bytes(width: Int = 1920, height: Int = 1080, durationSeconds: Int = 5): ByteArray {
        fun u32(v: Long): ByteArray = byteArrayOf(
            (v ushr 24).toByte(), (v ushr 16).toByte(), (v ushr 8).toByte(), v.toByte(),
        )
        fun box(type: String, payload: ByteArray): ByteArray {
            val out = ByteArrayOutputStream()
            out.write(u32((8 + payload.size).toLong()))
            out.write(type.toByteArray(Charsets.ISO_8859_1))
            out.write(payload)
            return out.toByteArray()
        }
        val ftyp = box("ftyp", "isom".toByteArray() + ByteArray(4) + "isom".toByteArray())
        val mvhdPayload = ByteArray(20)
        u32(1000L).copyInto(mvhdPayload, 12)
        u32((durationSeconds * 1000L)).copyInto(mvhdPayload, 16)
        val mvhd = box("mvhd", mvhdPayload)
        val tkhdPayload = ByteArray(84)
        u32((width.toLong() shl 16)).copyInto(tkhdPayload, 76)
        u32((height.toLong() shl 16)).copyInto(tkhdPayload, 80)
        val tkhd = box("tkhd", tkhdPayload)
        val trak = box("trak", tkhd)
        val moov = box("moov", mvhd + trak)
        return ftyp + moov
    }

    fun wavBytes(durationSeconds: Double = 1.0, sampleRate: Int = 8000): ByteArray {
        val dataSize = (durationSeconds * sampleRate * 2).toInt().coerceAtLeast(2)
        val out = ByteArrayOutputStream()
        fun le32(v: Int) = out.write(byteArrayOf((v and 0xFF).toByte(), ((v ushr 8) and 0xFF).toByte(), ((v ushr 16) and 0xFF).toByte(), ((v ushr 24) and 0xFF).toByte()))
        fun le16(v: Int) = out.write(byteArrayOf((v and 0xFF).toByte(), ((v ushr 8) and 0xFF).toByte()))
        out.write("RIFF".toByteArray()); le32(36 + dataSize); out.write("WAVE".toByteArray())
        out.write("fmt ".toByteArray()); le32(16)
        le16(1); le16(1); le32(sampleRate); le32(sampleRate * 2); le16(2); le16(16)
        out.write("data".toByteArray()); le32(dataSize)
        out.write(ByteArray(dataSize))
        return out.toByteArray()
    }

    fun flacPrefix(): ByteArray {
        val bytes = ByteArray(42)
        "fLaC".toByteArray().copyInto(bytes, 0)
        bytes[4] = 0x80.toByte()
        bytes[5] = 0
        bytes[6] = 0
        bytes[7] = 34
        val base = 18
        bytes[base] = 0x0A
        bytes[base + 1] = 0xC4.toByte()
        bytes[base + 2] = 0x40
        bytes[base + 3] = 0
        bytes[base + 4] = 0
        bytes[base + 5] = 0x0A
        bytes[base + 6] = 0xC4.toByte()
        bytes[base + 7] = 0x40
        return bytes
    }

    fun mp3Bytes(): ByteArray = "ID3".toByteArray() + ByteArray(32) { 0x01 }
    fun oggBytes(): ByteArray = "OggS".toByteArray() + ByteArray(32)
    fun aacBytes(): ByteArray = byteArrayOf(0xFF.toByte(), 0xF1.toByte()) + ByteArray(16)
    fun glbBytes(): ByteArray = "glTF".toByteArray() + byteArrayOf(2, 0, 0, 0) + ByteArray(16)
    fun gltfBytes(): ByteArray = """{"asset":{"version":"2.0"}}""".toByteArray()
    fun objBytes(): ByteArray = "# obj\nv 0 0 0\nf 1 1 1\n".toByteArray()
    fun fbxBytes(): ByteArray = "Kaydara FBX Binary  \u0000".toByteArray() + ByteArray(16)
    fun stlBytes(): ByteArray = "solid cube\nfacet normal 0 0 1\nendsolid cube\n".toByteArray()
    fun usdzBytes(): ByteArray = byteArrayOf(0x50, 0x4B, 0x03, 0x04) + ByteArray(32)
}
