use super::*;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn detects_members_only_from_video_renderer_badges() {
        let members_renderer = json!({
            "videoId": "v5rmK9i1jI8",
            "title": { "runs": [{ "text": "Exclusive stream" }] },
            "badges": [
                {
                    "metadataBadgeRenderer": {
                        "style": "BADGE_STYLE_TYPE_MEMBERS_ONLY",
                        "label": "Members only",
                        "icon": { "iconType": "SPONSORSHIP_STAR" }
                    }
                }
            ]
        });
        let item = parse_video_renderer(&members_renderer, Some("Channel"), None, false)
            .expect("should parse members video");
        assert!(item.members_only);

        let normal_renderer = json!({
            "videoId": "dQw4w9WgXcQ",
            "title": { "runs": [{ "text": "Members only reaction (public video)" }] },
            "badges": []
        });
        let normal = parse_video_renderer(&normal_renderer, Some("Channel"), None, false)
            .expect("should parse normal video");
        assert!(!normal.members_only);
    }

    #[test]
    fn detects_members_only_from_lockup_view_model() {
        let data = json!({
            "lockupViewModel": {
                "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                "contentId": "v5rmK9i1jI8",
                "metadata": {
                    "lockupMetadataViewModel": {
                        "title": { "content": "Video exclusivo" },
                        "metadata": {
                            "contentMetadataViewModel": {
                                "metadataRows": [
                                    { "metadataParts": [{ "text": { "content": "Canal" } }] },
                                    {
                                        "metadataParts": [{
                                            "badgeViewModel": {
                                                "badgeStyle": "BADGE_STYLE_TYPE_MEMBERS_ONLY",
                                                "label": "Solo para miembros"
                                            }
                                        }]
                                    }
                                ]
                            }
                        }
                    }
                }
            }
        });
        let items = parse_lockup_videos(&data);
        assert_eq!(items.len(), 1);
        assert!(items[0].members_only);
    }

    #[test]
    fn extracts_duration_from_non_first_lockup_overlay_and_time_status_overlay() {
        let lockup_data = json!({
            "lockupViewModel": {
                "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                "contentId": "abcDEF12345",
                "contentImage": {
                    "thumbnailViewModel": {
                        "overlays": [
                            { "thumbnailBottomOverlayViewModel": { "progressBar": { "percentDurationWatched": 40 } } },
                            {
                                "thumbnailOverlayBadgeViewModel": {
                                    "thumbnailBadges": [
                                        { "thumbnailBadgeViewModel": { "text": "HD" } },
                                        { "thumbnailBadgeViewModel": { "text": "14:27" } }
                                    ]
                                }
                            }
                        ]
                    }
                },
                "metadata": {
                    "lockupMetadataViewModel": {
                        "title": { "content": "Video con barra de progreso" }
                    }
                }
            }
        });
        let lockups = parse_lockup_videos(&lockup_data);
        assert_eq!(lockups.len(), 1);
        assert_eq!(lockups[0].duration, Some(14 * 60 + 27));
        assert_eq!(lockups[0].duration_text, "14:27");
        assert_eq!(lockups[0].watched_percent, Some(40));

        let overlay_only_renderer = json!({
            "videoId": "xyz98765432",
            "title": { "simpleText": "Grid video without lengthText" },
            "thumbnailOverlays": [
                {
                    "thumbnailOverlayTimeStatusRenderer": {
                        "text": { "simpleText": "1:02:05" },
                        "style": "DEFAULT"
                    }
                }
            ]
        });
        let item = parse_video_renderer(&overlay_only_renderer, None, None, false).unwrap();
        assert_eq!(item.duration, Some(3725));
        assert_eq!(item.duration_text, "1:02:05");
    }

    #[test]
    fn filters_out_ads_from_search_and_lockup_feeds() {
        let feed = json!({
            "contents": [
                {
                    "adSlotRenderer": {
                        "fulfillmentContent": {
                            "fulfilledLayout": {
                                "inFeedAdLayoutRenderer": {
                                    "renderingContent": {
                                        "lockupViewModel": {
                                            "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                                            "contentId": "ADvid000001",
                                            "metadata": { "lockupMetadataViewModel": { "title": { "content": "Sponsored Product" } } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                {
                    "promotedVideoRenderer": {
                        "videoId": "ADvid000002",
                        "title": { "simpleText": "Promoted Ad" }
                    }
                },
                {
                    "videoRenderer": {
                        "videoId": "ADvid000003",
                        "title": { "simpleText": "Badged Ad" },
                        "badges": [
                            { "metadataBadgeRenderer": { "label": "Sponsored" } }
                        ]
                    }
                },
                {
                    "videoRenderer": {
                        "videoId": "REALvid0001",
                        "title": { "simpleText": "Real Video" },
                        "lengthText": { "simpleText": "8:15" }
                    }
                }
            ]
        });

        let search_items = parse_search_items(&feed, 20);
        assert_eq!(search_items.len(), 1);
        assert_eq!(search_items[0].id, "REALvid0001");
        assert_eq!(search_items[0].duration_text, "8:15");

        let lockup_items = parse_lockup_videos(&feed);
        assert!(lockup_items.is_empty(), "adSlotRenderer lockup must be filtered out");
    }

    #[test]
    fn extracts_channel_url_and_recommended_mixes_from_lockups() {
        let feed = json!({
            "contents": [
                {
                    "lockupViewModel": {
                        "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                        "contentId": "dQw4w9WgXcQ",
                        "contentImage": {
                            "thumbnailViewModel": {
                                "image": { "sources": [{ "url": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" }] }
                            }
                        },
                        "metadata": {
                            "lockupMetadataViewModel": {
                                "title": { "content": "Never Gonna Give You Up" },
                                "image": {
                                    "decoratedAvatarViewModel": {
                                        "rendererContext": {
                                            "commandContext": {
                                                "onTap": {
                                                    "innertubeCommand": {
                                                        "browseEndpoint": {
                                                            "browseId": "UCuAXFkgsw1L7xaCfnd5JJOw",
                                                            "canonicalBaseUrl": "/@RickAstleyYT"
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                },
                                "metadata": {
                                    "contentMetadataViewModel": {
                                        "metadataRows": [{
                                            "metadataParts": [{ "text": { "content": "Rick Astley" } }]
                                        }]
                                    }
                                }
                            }
                        }
                    }
                },
                {
                    "lockupViewModel": {
                        "contentType": "LOCKUP_CONTENT_TYPE_PLAYLIST",
                        "contentId": "RDMM",
                        "rendererContext": {
                            "commandContext": {
                                "onTap": {
                                    "innertubeCommand": {
                                        "watchEndpoint": {
                                            "videoId": "dQw4w9WgXcQ",
                                            "playlistId": "RDMM"
                                        }
                                    }
                                }
                            }
                        },
                        "contentImage": {
                            "collectionThumbnailViewModel": {
                                "primaryThumbnail": {
                                    "thumbnailViewModel": {
                                        "image": { "sources": [{ "url": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" }] }
                                    }
                                }
                            }
                        },
                        "metadata": {
                            "lockupMetadataViewModel": {
                                "title": { "content": "My Mix" },
                                "metadata": {
                                    "contentMetadataViewModel": {
                                        "metadataRows": [{
                                            "metadataParts": [{ "text": { "content": "Rick Astley, a-ha and more" } }]
                                        }]
                                    }
                                }
                            }
                        }
                    }
                }
            ]
        });

        let videos = parse_lockup_videos(&feed);
        assert_eq!(videos.len(), 1);
        assert_eq!(
            videos[0].channel_url.as_deref(),
            Some("https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw")
        );

        let mixes = parse_recommended_mixes(&feed);
        assert_eq!(mixes.len(), 1);
        assert_eq!(mixes[0].id, "RDMM");
        assert_eq!(mixes[0].result_type.as_deref(), Some("mix"));
        assert_eq!(mixes[0].url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDMM");
    }

    #[test]
    fn upgrades_low_res_music_thumbnails_and_picks_largest() {
        assert_eq!(
            upgrade_thumbnail_url("https://lh3.googleusercontent.com/abc=w120-h120-l90-rj"),
            "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj"
        );
        assert_eq!(
            upgrade_thumbnail_url("https://lh3.googleusercontent.com/abc=s88-c-k-no-rj"),
            "https://lh3.googleusercontent.com/abc=s544-c-k-no-rj"
        );
        assert_eq!(
            upgrade_thumbnail_url("https://lh3.googleusercontent.com/abc=w800-h800-l90-rj"),
            "https://lh3.googleusercontent.com/abc=w800-h800-l90-rj"
        );
        // Non-square thumbnails keep their original aspect ratio
        assert_eq!(
            upgrade_thumbnail_url("https://lh3.googleusercontent.com/abc=w320-h180-l90-rj"),
            "https://lh3.googleusercontent.com/abc=w320-h180-l90-rj"
        );

        let node = json!({
            "thumbnails": [
                {"url": "https://lh3.googleusercontent.com/xyz=w226-h226-l90-rj", "width": 226, "height": 226},
                {"url": "https://lh3.googleusercontent.com/xyz=w60-h60-l90-rj", "width": 60, "height": 60}
            ]
        });
        assert_eq!(
            last_thumbnail_url(Some(&node)).as_deref(),
            Some("https://lh3.googleusercontent.com/xyz=w544-h544-l90-rj")
        );
    }

    #[test]
    fn parses_chapters_from_description_timestamps() {
        let desc = "Check out this video!\n0:00 Intro\n01:30 - Main Topic\n[05:45] Deep Dive\n1:02:10 Outro & Summary\n";
        let chapters = parse_chapters_from_description(desc, Some(4000.0));
        assert_eq!(chapters.len(), 4);
        assert_eq!(chapters[0].title, "Intro");
        assert_eq!(chapters[0].start_time, 0.0);
        assert_eq!(chapters[0].end_time, Some(90.0));
        assert_eq!(chapters[1].title, "Main Topic");
        assert_eq!(chapters[1].start_time, 90.0);
        assert_eq!(chapters[2].title, "Deep Dive");
        assert_eq!(chapters[2].start_time, 345.0);
        assert_eq!(chapters[3].title, "Outro & Summary");
        assert_eq!(chapters[3].start_time, 3730.0);
        assert_eq!(chapters[3].end_time, Some(4000.0));
    }

    #[test]
    fn parses_youtube_storyboard_spec() {
        let spec = "https://i.ytimg.com/sb/abc12345678/storyboard3_L$L/$N.jpg?sqp=test|48#27#100#10#10#0#default#rs1|80#45#100#10#10#2000#M$M#rs2|160#90#100#5#5#2000#M$M#rs3";
        let sb = parse_storyboard_spec(spec, Some(200.0)).expect("storyboard parsed");
        assert_eq!(sb.frame_width, 160);
        assert_eq!(sb.frame_height, 90);
        assert_eq!(sb.frame_count, 100);
        assert_eq!(sb.cols, 5);
        assert_eq!(sb.rows, 5);
        assert_eq!(sb.interval_ms, 2000);
        assert!(sb.template_url.contains("storyboard3_L2/M$M.jpg"));
        assert!(sb.template_url.contains("sigh=rs3"));
    }

    #[test]
    fn builds_safe_timedtext_vtt_url_with_translation() {
        let url = build_timedtext_vtt_url(
            "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&fmt=srv3",
            Some("es"),
        )
        .expect("valid timedtext url");
        assert!(url.contains("fmt=vtt"));
        assert!(url.contains("tlang=es"));
        assert!(!url.contains("fmt=srv3"));

        assert!(build_timedtext_vtt_url("https://evil.example.com/api/timedtext?v=1", None).is_err());
    }

    #[test]
    fn converts_srv1_and_srv3_xml_subtitles_to_vtt() {
        let srv1 = r#"<transcript><text start="1.5" dur="2.0">Hola &amp; mundo</text></transcript>"#;
        let vtt1 = convert_xml_subtitles_to_vtt(srv1).expect("srv1 vtt");
        assert!(vtt1.starts_with("WEBVTT"));
        assert!(vtt1.contains("00:00:01.500 --> 00:00:03.500"));
        assert!(vtt1.contains("Hola & mundo"));

        let srv3 = r#"<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body><p t="18640" d="3240"><s>Hola</s><s t="200"> mundo</s></p></body></timedtext>"#;
        let vtt3 = convert_xml_subtitles_to_vtt(srv3).expect("srv3 vtt");
        assert!(vtt3.starts_with("WEBVTT"));
        assert!(vtt3.contains("00:00:18.640 --> 00:00:21.880"));
        assert!(vtt3.contains("Hola mundo"));
    }

    #[test]
    fn parses_modern_entity_comments_response() {
        let resp = json!({
            "onResponseReceivedEndpoints": [
                {
                    "reloadContinuationItemsCommand": {
                        "continuationItems": [
                            {
                                "commentThreadRenderer": {
                                    "commentViewModel": {
                                        "commentViewModel": {
                                            "commentKey": "ck_1",
                                            "pinnedText": "Fijado por Creador"
                                        }
                                    },
                                    "replies": {
                                        "commentRepliesRenderer": {
                                            "contents": [{
                                                "continuationItemRenderer": {
                                                    "continuationEndpoint": {
                                                        "continuationCommand": { "token": "rep_tok_1" }
                                                    }
                                                }
                                            }]
                                        }
                                    }
                                }
                            },
                            {
                                "continuationItemRenderer": {
                                    "continuationEndpoint": {
                                        "continuationCommand": { "token": "next_page_tok" }
                                    }
                                }
                            }
                        ]
                    }
                }
            ],
            "frameworkUpdates": {
                "entityBatchUpdate": {
                    "mutations": [
                        {
                            "entityKey": "ck_1",
                            "payload": {
                                "commentEntityPayload": {
                                    "properties": {
                                        "commentId": "Ugx123",
                                        "content": { "content": "Excelente video 01:20!" },
                                        "publishedTime": "hace 2 días",
                                        "replyLevel": 0
                                    },
                                    "author": {
                                        "displayName": "@tester",
                                        "avatarThumbnailUrl": "https://yt3.ggpht.com/avatar.jpg",
                                        "channelUrl": "/@tester",
                                        "isCreator": true
                                    },
                                    "toolbar": {
                                        "likeCountLiked": "42",
                                        "likeCountNotliked": "41",
                                        "replyCount": "3"
                                    }
                                }
                            }
                        }
                    ]
                }
            }
        });

        let page = parse_comments_response(&resp);
        assert_eq!(page.comments.len(), 1);
        assert_eq!(page.comments[0].author, "@tester");
        assert_eq!(page.comments[0].text, "Excelente video 01:20!");
        assert!(page.comments[0].is_channel_owner);
        assert!(page.comments[0].is_pinned);
        assert_eq!(page.comments[0].like_count_text, "41");
        assert_eq!(page.comments[0].reply_count, 3);
        assert_eq!(page.comments[0].replies_continuation.as_deref(), Some("rep_tok_1"));
        assert_eq!(page.next_continuation.as_deref(), Some("next_page_tok"));
    }
}

#[cfg(test)]
mod subscription_tests {
    use super::*;

    #[test]
    fn parses_fechannels_and_guide_subscriptions() {
        let fechannels = json!({
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "itemSectionRenderer": {
                                            "contents": [{
                                                "shelfRenderer": {
                                                    "content": {
                                                        "expandedShelfContentsRenderer": {
                                                            "items": [{
                                                                "channelRenderer": {
                                                                    "channelId": "UC1234567890abcdefghijkl",
                                                                    "title": { "simpleText": "Veritasium" },
                                                                    "navigationEndpoint": {
                                                                        "browseEndpoint": {
                                                                            "browseId": "UC1234567890abcdefghijkl",
                                                                            "canonicalBaseUrl": "/@veritasium"
                                                                        }
                                                                    },
                                                                    "thumbnail": {
                                                                        "thumbnails": [{
                                                                            "url": "//yt3.googleusercontent.com/abc=s88-c-k-c0x00ffffff-no-rj",
                                                                            "width": 88,
                                                                            "height": 88
                                                                        }]
                                                                    },
                                                                    "subscriberCountText": { "simpleText": "15M suscriptores" }
                                                                }
                                                            }]
                                                        }
                                                    }
                                                }
                                            }]
                                        }
                                    }]
                                }
                            }
                        }
                    }]
                }
            }
        });

        let parsed = parse_subscribed_channels(&fechannels);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].channel_id, "UC1234567890abcdefghijkl");
        assert_eq!(parsed[0].name, "Veritasium");
        assert_eq!(parsed[0].handle, "@veritasium");
        assert_eq!(
            parsed[0].url,
            "https://www.youtube.com/channel/UC1234567890abcdefghijkl/videos"
        );
        assert!(parsed[0].thumbnail.starts_with("https://yt3.googleusercontent.com/"));
        assert_eq!(parsed[0].subscriber_count.as_deref(), Some("15M suscriptores"));

        let guide = json!({
            "items": [{
                "guideSubscriptionsSectionRenderer": {
                    "items": [{
                        "guideEntryRenderer": {
                            "navigationEndpoint": {
                                "browseEndpoint": {
                                    "browseId": "UC9999999999abcdefghijkl",
                                    "canonicalBaseUrl": "/@dotcsv"
                                }
                            },
                            "formattedTitle": { "simpleText": "Dot CSV" },
                            "thumbnail": {
                                "thumbnails": [{ "url": "https://yt3.ggpht.com/avatar.jpg" }]
                            }
                        }
                    }]
                }
            }]
        });
        let guide_parsed = parse_guide_subscriptions(&guide);
        assert_eq!(guide_parsed.len(), 1);
        assert_eq!(guide_parsed[0].channel_id, "UC9999999999abcdefghijkl");
        assert_eq!(guide_parsed[0].name, "Dot CSV");
        assert_eq!(guide_parsed[0].handle, "@dotcsv");
    }

    #[test]
    fn parses_vtt_cues_selects_track_and_slices_window() {
        let vtt = "WEBVTT\n\n\
00:00:10.000 --> 00:00:14.000\n<c>Hola</c> &amp; bienvenidos\n\n\
00:00:14.000 --> 00:00:18.000\nHola &amp; bienvenidos\n\n\
00:01:00.000 --> 00:01:05.000\nMomento principal del video\n\n\
00:03:00.000 --> 00:03:05.000\nFinal lejano\n";
        let cues = parse_vtt_cues(vtt);
        assert_eq!(cues.len(), 3);
        assert_eq!(cues[0].text, "Hola & bienvenidos");
        assert_eq!(cues[1].text, "Momento principal del video");

        let past = [
            CaptionCue { start_secs: 0., end_secs: 1., text: "inicio".into() },
            CaptionCue { start_secs: 2., end_secs: 4., text: "ahora".into() },
            CaptionCue { start_secs: 5., end_secs: 7., text: "futuro".into() },
        ];
        assert_eq!(recent_caption_window(&past, 6., 45., 5), "ahora");
        assert_eq!(recent_caption_window(&past, 4., 45., 600), "inicio ahora");
        assert_eq!(recent_caption_window(&[], 4., 45., 600), "");
        assert_eq!(recent_caption_window(&past, 4., 45., 0), "");
        assert_eq!(recent_caption_window(&past, f64::NAN, 45., 600), "");
        assert_eq!(recent_caption_window(&past, 100., 10., 600), "");
        let utf8_long = [CaptionCue { start_secs: 0., end_secs: 2., text: "áéíóúñ mundo".into() }];
        assert_eq!(recent_caption_window(&utf8_long, 3., 45., 5), "mundo");
        let rolling = [
            CaptionCue { start_secs: 0., end_secs: 2., text: "Hola mundo".into() },
            CaptionCue { start_secs: 2., end_secs: 4., text: "Hola mundo bonito".into() },
            CaptionCue { start_secs: 4., end_secs: 6., text: "bonito".into() },
        ];
        assert_eq!(recent_caption_window(&rolling, 6., 45., 600), "Hola mundo bonito");
        let window = slice_caption_window(&cues, 55.0, 45.0, 600);
        assert!(window.contains("Hola & bienvenidos"));
        assert!(window.contains("Momento principal del video"));
        assert!(!window.contains("Final lejano"));

        let capped = slice_caption_window(&cues, 55.0, 45.0, 28);
        assert!(capped.chars().count() <= 28);

        let tracks = vec![
            CaptionTrack {
                base_url: "https://www.youtube.com/api/timedtext?v=1&lang=en".into(),
                language_code: "en".into(),
                name: "English".into(),
                is_auto: false,
                is_translatable: true,
            },
            CaptionTrack {
                base_url: "https://www.youtube.com/api/timedtext?v=1&lang=es".into(),
                language_code: "es".into(),
                name: "Spanish (auto)".into(),
                is_auto: true,
                is_translatable: true,
            },
            CaptionTrack {
                base_url: "https://www.youtube.com/api/timedtext?v=1&lang=es-419".into(),
                language_code: "es-419".into(),
                name: "Spanish".into(),
                is_auto: false,
                is_translatable: true,
            },
        ];
        let best = select_best_caption_track(&tracks, Some("es")).expect("track");
        assert_eq!(best.language_code, "es-419");
        assert!(!best.is_auto);

        let fallback = select_best_caption_track(&tracks, Some("fr")).expect("fallback");
        assert_eq!(fallback.language_code, "es-419");
    }

    #[test]
    fn extracts_search_recency_metadata_and_maps_params() {
        assert_eq!(search_recency_params(Some("today")), Some("EgIIAg=="));
        assert_eq!(search_recency_params(Some("week")), Some("EgIIAw=="));
        assert_eq!(search_recency_params(Some("month")), Some("EgIIBA=="));
        assert_eq!(search_recency_params(Some("recent")), Some("CAI="));
        assert_eq!(search_recency_params(Some("invalid")), None);
        assert_eq!(search_recency_params(None), None);

        let feed = json!({
            "contents": [
                {
                    "videoRenderer": {
                        "videoId": "NEWSvid0001",
                        "title": { "simpleText": "Resumen del directo de hoy" },
                        "lengthText": { "simpleText": "28:10" },
                        "publishedTimeText": { "simpleText": "hace 3 horas" },
                        "detailedMetadataSnippets": [
                            { "snippetText": { "runs": [{ "text": "Todas las noticias " }, { "text": "del stream." }] } }
                        ]
                    }
                }
            ]
        });

        let items = parse_search_items(&feed, 10);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].published_time_text.as_deref(), Some("hace 3 horas"));
        assert_eq!(
            items[0].description_snippet.as_deref(),
            Some("Todas las noticias del stream.")
        );
    }

    #[test]
    fn extracts_published_time_from_lockup_view_model() {
        let data = json!({
            "contents": [{
                "lockupViewModel": {
                    "contentId": "LCKPvid0001",
                    "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                    "metadata": {
                        "lockupMetadataViewModel": {
                            "title": { "content": "Nikke Special Stream Recap" },
                            "metadata": {
                                "contentMetadataViewModel": {
                                    "metadataRows": [
                                        {
                                            "metadataParts": [
                                                { "text": { "content": "CommanderYT" } }
                                            ]
                                        },
                                        {
                                            "metadataParts": [
                                                { "text": { "content": "45K vistas" } },
                                                { "text": { "content": "hace 2 días" } }
                                            ]
                                        }
                                    ]
                                }
                            }
                        }
                    }
                }
            }]
        });

        let items = parse_lockup_videos(&data);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].channel, "CommanderYT");
        assert_eq!(items[0].published_time_text.as_deref(), Some("hace 2 días"));
    }
}
