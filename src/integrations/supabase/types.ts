export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.17"
  }
  public: {
    Tables: {
      aml_alerts: {
        Row: {
          case_id: string | null
          created_at: string
          deal_id: string | null
          dedupe_key: string
          details: NonNullable<Json>
          id: string
          rule_code: string
          severity: string
          status: string
          subject_user_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          case_id?: string | null
          created_at?: string
          deal_id?: string | null
          dedupe_key: string
          details?: NonNullable<Json>
          id?: string
          rule_code: string
          severity: string
          status?: string
          subject_user_id: string
          updated_at?: string
        }
        Update: {
          case_id?: string | null
          created_at?: string
          deal_id?: string | null
          dedupe_key?: string
          details?: NonNullable<Json>
          id?: string
          rule_code?: string
          severity?: string
          status?: string
          subject_user_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "aml_alerts_case_id_fkey"
            columns: ["case_id"]
            isOneToOne: false
            referencedRelation: "aml_cases"
            referencedColumns: ["id"]
          },
        ]
      }
      aml_case_files: {
        Row: {
          case_id: string
          created_at: string
          id: string
          prepared_by: string
          sha256: string
          status: string
          summary: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          case_id: string
          created_at?: string
          id?: string
          prepared_by: string
          sha256: string
          status?: string
          summary?: NonNullable<Json>
        }
        Update: {
          case_id?: string
          created_at?: string
          id?: string
          prepared_by?: string
          sha256?: string
          status?: string
          summary?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "aml_case_files_case_id_fkey"
            columns: ["case_id"]
            isOneToOne: false
            referencedRelation: "aml_cases"
            referencedColumns: ["id"]
          },
        ]
      }
      aml_case_notes: {
        Row: {
          author_id: string | null
          body: string
          case_id: string
          created_at: string
          id: string
          kind: string
          url: string | null
        }
        ComputedFields: never
        Insert: {
          author_id?: string | null
          body: string
          case_id: string
          created_at?: string
          id?: string
          kind: string
          url?: string | null
        }
        Update: {
          author_id?: string | null
          body?: string
          case_id?: string
          created_at?: string
          id?: string
          kind?: string
          url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "aml_case_notes_case_id_fkey"
            columns: ["case_id"]
            isOneToOne: false
            referencedRelation: "aml_cases"
            referencedColumns: ["id"]
          },
        ]
      }
      aml_cases: {
        Row: {
          assignee_id: string | null
          closed_at: string | null
          created_at: string
          decided_at: string | null
          decided_by: string | null
          decision: string | null
          decision_proposed_by: string | null
          decision_reason: string | null
          holds_money: boolean
          id: string
          opened_by: string | null
          origin: string
          proposal_version: number
          proposed_at: string | null
          proposed_by: string | null
          proposed_decision: string | null
          proposed_reason: string | null
          proposed_refund_deal_ids: string[] | null
          ref: string
          refund_allowed: boolean
          refund_deal_ids: string[]
          status: string
          subject_user_id: string
          title: string
          updated_at: string
          aml_refund_only_deals: string[] | null
        }
        ComputedFields: "aml_refund_only_deals"
        Insert: {
          assignee_id?: string | null
          closed_at?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision?: string | null
          decision_proposed_by?: string | null
          decision_reason?: string | null
          holds_money?: boolean
          id?: string
          opened_by?: string | null
          origin: string
          proposal_version?: number
          proposed_at?: string | null
          proposed_by?: string | null
          proposed_decision?: string | null
          proposed_reason?: string | null
          proposed_refund_deal_ids?: string[] | null
          ref?: string
          refund_allowed?: boolean
          refund_deal_ids?: string[]
          status?: string
          subject_user_id: string
          title: string
          updated_at?: string
        }
        Update: {
          assignee_id?: string | null
          closed_at?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision?: string | null
          decision_proposed_by?: string | null
          decision_reason?: string | null
          holds_money?: boolean
          id?: string
          opened_by?: string | null
          origin?: string
          proposal_version?: number
          proposed_at?: string | null
          proposed_by?: string | null
          proposed_decision?: string | null
          proposed_reason?: string | null
          proposed_refund_deal_ids?: string[] | null
          ref?: string
          refund_allowed?: boolean
          refund_deal_ids?: string[]
          status?: string
          subject_user_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      aml_list_entries: {
        Row: {
          active: boolean
          aliases: string[]
          category: string
          country: string | null
          created_at: string
          date_of_birth: string | null
          deactivated_at: string | null
          id: string
          list_code: string
          name: string
          name_normalized: string
          reference: string | null
          upload_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          aliases?: string[]
          category: string
          country?: string | null
          created_at?: string
          date_of_birth?: string | null
          deactivated_at?: string | null
          id?: string
          list_code: string
          name: string
          name_normalized?: string
          reference?: string | null
          upload_id?: string | null
        }
        Update: {
          active?: boolean
          aliases?: string[]
          category?: string
          country?: string | null
          created_at?: string
          date_of_birth?: string | null
          deactivated_at?: string | null
          id?: string
          list_code?: string
          name?: string
          name_normalized?: string
          reference?: string | null
          upload_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "aml_list_entries_upload_id_fkey"
            columns: ["upload_id"]
            isOneToOne: false
            referencedRelation: "aml_list_uploads"
            referencedColumns: ["id"]
          },
        ]
      }
      aml_list_uploads: {
        Row: {
          created_at: string
          decided_at: string | null
          decided_by: string | null
          decision_note: string | null
          file_name: string
          id: string
          list_code: string
          mode: string
          reason: string
          replaced_count: number
          row_count: number
          sha256: string
          status: string
          uploaded_by: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          file_name: string
          id?: string
          list_code: string
          mode?: string
          reason: string
          replaced_count?: number
          row_count: number
          sha256: string
          status?: string
          uploaded_by: string
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          file_name?: string
          id?: string
          list_code?: string
          mode?: string
          reason?: string
          replaced_count?: number
          row_count?: number
          sha256?: string
          status?: string
          uploaded_by?: string
        }
        Relationships: []
      }
      aml_screenings: {
        Row: {
          case_id: string | null
          created_at: string
          created_by: string | null
          disposition: string | null
          flags: NonNullable<Json>
          id: string
          matches: NonNullable<Json>
          providers: NonNullable<Json>
          result: string
          subject_user_id: string
          subjects: NonNullable<Json>
          top_score: number
          trigger: string
        }
        ComputedFields: never
        Insert: {
          case_id?: string | null
          created_at?: string
          created_by?: string | null
          disposition?: string | null
          flags?: NonNullable<Json>
          id?: string
          matches?: NonNullable<Json>
          providers?: NonNullable<Json>
          result: string
          subject_user_id: string
          subjects?: NonNullable<Json>
          top_score?: number
          trigger: string
        }
        Update: {
          case_id?: string | null
          created_at?: string
          created_by?: string | null
          disposition?: string | null
          flags?: NonNullable<Json>
          id?: string
          matches?: NonNullable<Json>
          providers?: NonNullable<Json>
          result?: string
          subject_user_id?: string
          subjects?: NonNullable<Json>
          top_score?: number
          trigger?: string
        }
        Relationships: [
          {
            foreignKeyName: "aml_screenings_case_id_fkey"
            columns: ["case_id"]
            isOneToOne: false
            referencedRelation: "aml_cases"
            referencedColumns: ["id"]
          },
        ]
      }
      auction_fee_settings: {
        Row: {
          default_commission: number
          fixed_usd: number
          id: boolean
          max_commission: number
          max_usd: number | null
          min_usd: number
          mode: string
          percent: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          default_commission?: number
          fixed_usd?: number
          id?: boolean
          max_commission?: number
          max_usd?: number | null
          min_usd?: number
          mode?: string
          percent?: number
          updated_at?: string
        }
        Update: {
          default_commission?: number
          fixed_usd?: number
          id?: boolean
          max_commission?: number
          max_usd?: number | null
          min_usd?: number
          mode?: string
          percent?: number
          updated_at?: string
        }
        Relationships: []
      }
      auction_lots: {
        Row: {
          auction_id: string
          deal_id: string | null
          description: string
          funded_deal_id: string | null
          funding_tx_id: string | null
          id: string
          images: string[]
          organiser_pct: number | null
          owner_id: string
          owner_pct: number | null
          split_locked_at: string | null
          status: string
          title: string
        }
        ComputedFields: never
        Insert: {
          auction_id: string
          deal_id?: string | null
          description?: string
          funded_deal_id?: string | null
          funding_tx_id?: string | null
          id?: string
          images?: string[]
          organiser_pct?: number | null
          owner_id: string
          owner_pct?: number | null
          split_locked_at?: string | null
          status?: string
          title: string
        }
        Update: {
          auction_id?: string
          deal_id?: string | null
          description?: string
          funded_deal_id?: string | null
          funding_tx_id?: string | null
          id?: string
          images?: string[]
          organiser_pct?: number | null
          owner_id?: string
          owner_pct?: number | null
          split_locked_at?: string | null
          status?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "auction_lots_auction_id_fkey"
            columns: ["auction_id"]
            isOneToOne: false
            referencedRelation: "auctions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auction_lots_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auction_lots_funded_deal_id_fkey"
            columns: ["funded_deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auction_lots_funding_tx_id_fkey"
            columns: ["funding_tx_id"]
            isOneToOne: false
            referencedRelation: "deal_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auction_lots_funding_tx_id_fkey"
            columns: ["funding_tx_id"]
            isOneToOne: false
            referencedRelation: "finance_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      auctions: {
        Row: {
          created_at: string
          currency: string
          id: string
          inspection_hours: number
          organiser_commission_pct: number
          organiser_id: string
          payment_deadline_hours: number
          platform: string
          starts_at: string | null
          status: string
          stream_url: string | null
          title: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency: string
          id?: string
          inspection_hours?: number
          organiser_commission_pct?: number
          organiser_id: string
          payment_deadline_hours?: number
          platform: string
          starts_at?: string | null
          status?: string
          stream_url?: string | null
          title: string
        }
        Update: {
          created_at?: string
          currency?: string
          id?: string
          inspection_hours?: number
          organiser_commission_pct?: number
          organiser_id?: string
          payment_deadline_hours?: number
          platform?: string
          starts_at?: string | null
          status?: string
          stream_url?: string | null
          title?: string
        }
        Relationships: []
      }
      audit_logs: {
        Row: {
          action: string
          actor_source: string | null
          created_at: string
          entity: string
          entity_id: string | null
          id: string
          ip: string | null
          new_value: Json | null
          old_value: Json | null
          user_agent: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_source?: string | null
          created_at?: string
          entity: string
          entity_id?: string | null
          id?: string
          ip?: string | null
          new_value?: Json | null
          old_value?: Json | null
          user_agent?: string | null
          user_id?: string | null
        }
        Update: {
          action?: string
          actor_source?: string | null
          created_at?: string
          entity?: string
          entity_id?: string | null
          id?: string
          ip?: string | null
          new_value?: Json | null
          old_value?: Json | null
          user_agent?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      business_profiles: {
        Row: {
          authorized_person: string | null
          country: string
          created_at: string
          legal_name: string
          registration_number: string
          tax_number: string | null
          updated_at: string
          user_id: string
          verification_status: string
        }
        ComputedFields: never
        Insert: {
          authorized_person?: string | null
          country: string
          created_at?: string
          legal_name: string
          registration_number: string
          tax_number?: string | null
          updated_at?: string
          user_id: string
          verification_status?: string
        }
        Update: {
          authorized_person?: string | null
          country?: string
          created_at?: string
          legal_name?: string
          registration_number?: string
          tax_number?: string | null
          updated_at?: string
          user_id?: string
          verification_status?: string
        }
        Relationships: []
      }
      cancellation_requests: {
        Row: {
          created_at: string
          deal_id: string
          decided_at: string | null
          decided_by: string | null
          decision_note: string | null
          fee_policy: string | null
          fee_refund_transaction_id: string | null
          id: string
          proposal_version: number
          proposed_at: string | null
          proposed_by: string | null
          proposed_insight_fault: boolean
          proposed_note: string | null
          reason: string
          refund_transaction_id: string | null
          requested_by: string
          requester_side: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          deal_id: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          fee_policy?: string | null
          fee_refund_transaction_id?: string | null
          id?: string
          proposal_version?: number
          proposed_at?: string | null
          proposed_by?: string | null
          proposed_insight_fault?: boolean
          proposed_note?: string | null
          reason: string
          refund_transaction_id?: string | null
          requested_by: string
          requester_side: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          deal_id?: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          fee_policy?: string | null
          fee_refund_transaction_id?: string | null
          id?: string
          proposal_version?: number
          proposed_at?: string | null
          proposed_by?: string | null
          proposed_insight_fault?: boolean
          proposed_note?: string | null
          reason?: string
          refund_transaction_id?: string | null
          requested_by?: string
          requester_side?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cancellation_requests_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancellation_requests_fee_refund_transaction_id_fkey"
            columns: ["fee_refund_transaction_id"]
            isOneToOne: false
            referencedRelation: "deal_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancellation_requests_fee_refund_transaction_id_fkey"
            columns: ["fee_refund_transaction_id"]
            isOneToOne: false
            referencedRelation: "finance_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancellation_requests_refund_transaction_id_fkey"
            columns: ["refund_transaction_id"]
            isOneToOne: false
            referencedRelation: "deal_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancellation_requests_refund_transaction_id_fkey"
            columns: ["refund_transaction_id"]
            isOneToOne: false
            referencedRelation: "finance_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_attachments: {
        Row: {
          category: string
          created_at: string
          deal_id: string
          file_name: string
          file_path: string
          id: string
          uploaded_by: string
        }
        ComputedFields: never
        Insert: {
          category?: string
          created_at?: string
          deal_id: string
          file_name: string
          file_path: string
          id?: string
          uploaded_by: string
        }
        Update: {
          category?: string
          created_at?: string
          deal_id?: string
          file_name?: string
          file_path?: string
          id?: string
          uploaded_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_attachments_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_events: {
        Row: {
          actor_id: string | null
          created_at: string
          deal_id: string
          id: string
          note: string | null
          title: string
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          created_at?: string
          deal_id: string
          id?: string
          note?: string | null
          title: string
        }
        Update: {
          actor_id?: string | null
          created_at?: string
          deal_id?: string
          id?: string
          note?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_events_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_links: {
        Row: {
          acceptance_criteria: string
          active: boolean
          amount: number
          auto_release: boolean
          cancellation_conditions: string
          code: string
          created_at: string
          currency: string
          deal_type: string
          delivery_days: number
          description: string
          expires_at: string | null
          fee_payer: string
          id: string
          inspection_days: number
          max_uses: number | null
          owner_id: string
          quantity: number
          refund_conditions: string
          shipping_required: boolean
          shipping_responsibility: string
          supplier_country: string | null
          title: string
          updated_at: string
          uses: number
        }
        ComputedFields: never
        Insert: {
          acceptance_criteria?: string
          active?: boolean
          amount: number
          auto_release?: boolean
          cancellation_conditions?: string
          code: string
          created_at?: string
          currency: string
          deal_type: string
          delivery_days?: number
          description?: string
          expires_at?: string | null
          fee_payer?: string
          id?: string
          inspection_days?: number
          max_uses?: number | null
          owner_id: string
          quantity?: number
          refund_conditions?: string
          shipping_required?: boolean
          shipping_responsibility?: string
          supplier_country?: string | null
          title: string
          updated_at?: string
          uses?: number
        }
        Update: {
          acceptance_criteria?: string
          active?: boolean
          amount?: number
          auto_release?: boolean
          cancellation_conditions?: string
          code?: string
          created_at?: string
          currency?: string
          deal_type?: string
          delivery_days?: number
          description?: string
          expires_at?: string | null
          fee_payer?: string
          id?: string
          inspection_days?: number
          max_uses?: number | null
          owner_id?: string
          quantity?: number
          refund_conditions?: string
          shipping_required?: boolean
          shipping_responsibility?: string
          supplier_country?: string | null
          title?: string
          updated_at?: string
          uses?: number
        }
        Relationships: []
      }
      deal_messages: {
        Row: {
          author_id: string | null
          author_kind: string
          author_name: string
          body: string
          created_at: string
          deal_id: string
          id: string
        }
        ComputedFields: never
        Insert: {
          author_id?: string | null
          author_kind?: string
          author_name?: string
          body: string
          created_at?: string
          deal_id: string
          id?: string
        }
        Update: {
          author_id?: string | null
          author_kind?: string
          author_name?: string
          body?: string
          created_at?: string
          deal_id?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_messages_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_milestones: {
        Row: {
          amount: number
          approved_at: string | null
          auto_release_at: string | null
          created_at: string
          deal_id: string
          description: string | null
          due_date: string | null
          evidence_note: string | null
          evidence_required: string | null
          fee_share: number
          funded_at: string | null
          id: string
          kind: string
          net_released: number
          released_at: string | null
          retention_amount: number
          revision_note: string | null
          seq: number
          status: string
          submitted_at: string | null
          title: string
          updated_at: string
          vat: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          approved_at?: string | null
          auto_release_at?: string | null
          created_at?: string
          deal_id: string
          description?: string | null
          due_date?: string | null
          evidence_note?: string | null
          evidence_required?: string | null
          fee_share?: number
          funded_at?: string | null
          id?: string
          kind?: string
          net_released?: number
          released_at?: string | null
          retention_amount?: number
          revision_note?: string | null
          seq: number
          status?: string
          submitted_at?: string | null
          title: string
          updated_at?: string
          vat?: number
        }
        Update: {
          amount?: number
          approved_at?: string | null
          auto_release_at?: string | null
          created_at?: string
          deal_id?: string
          description?: string | null
          due_date?: string | null
          evidence_note?: string | null
          evidence_required?: string | null
          fee_share?: number
          funded_at?: string | null
          id?: string
          kind?: string
          net_released?: number
          released_at?: string | null
          retention_amount?: number
          revision_note?: string | null
          seq?: number
          status?: string
          submitted_at?: string | null
          title?: string
          updated_at?: string
          vat?: number
        }
        Relationships: [
          {
            foreignKeyName: "deal_milestones_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_payout_splits: {
        Row: {
          amount: number
          beneficiary_id: string
          currency: string
          deal_id: string
          id: string
          pct: number
          release_tx_id: string | null
          role: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          beneficiary_id: string
          currency: string
          deal_id: string
          id?: string
          pct: number
          release_tx_id?: string | null
          role: string
        }
        Update: {
          amount?: number
          beneficiary_id?: string
          currency?: string
          deal_id?: string
          id?: string
          pct?: number
          release_tx_id?: string | null
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_payout_splits_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_payout_splits_release_tx_id_fkey"
            columns: ["release_tx_id"]
            isOneToOne: true
            referencedRelation: "deal_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_payout_splits_release_tx_id_fkey"
            columns: ["release_tx_id"]
            isOneToOne: true
            referencedRelation: "finance_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_ratings: {
        Row: {
          comment: string | null
          created_at: string
          deal_id: string
          id: string
          ratee_id: string
          rater_id: string
          score: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          comment?: string | null
          created_at?: string
          deal_id: string
          id?: string
          ratee_id: string
          rater_id: string
          score: number
          updated_at?: string
        }
        Update: {
          comment?: string | null
          created_at?: string
          deal_id?: string
          id?: string
          ratee_id?: string
          rater_id?: string
          score?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_ratings_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_routes: {
        Row: {
          deal_id: string
          locked_at: string
          provider: string
          reasons: Json | null
          rule_version: string | null
        }
        ComputedFields: never
        Insert: {
          deal_id: string
          locked_at?: string
          provider: string
          reasons?: Json | null
          rule_version?: string | null
        }
        Update: {
          deal_id?: string
          locked_at?: string
          provider?: string
          reasons?: Json | null
          rule_version?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "deal_routes_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: true
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_term_versions: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          created_at: string
          created_by: string | null
          deal_id: string
          id: string
          note: string | null
          snapshot: NonNullable<Json>
          version: number
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          created_by?: string | null
          deal_id: string
          id?: string
          note?: string | null
          snapshot: NonNullable<Json>
          version: number
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          created_by?: string | null
          deal_id?: string
          id?: string
          note?: string | null
          snapshot?: NonNullable<Json>
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "deal_term_versions_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      deal_transactions: {
        Row: {
          amount: number
          auction_dispute_id: string | null
          created_at: string
          created_by: string | null
          currency: string
          deal_id: string
          error_message: string | null
          fee: number
          fx_quote_id: string | null
          id: string
          idempotency_key: string | null
          kind: string
          milestone_id: string | null
          note: string | null
          original_transaction_id: string | null
          payout_split_id: string | null
          provider: string
          provider_ref: string | null
          release_part: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          auction_dispute_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          deal_id: string
          error_message?: string | null
          fee?: number
          fx_quote_id?: string | null
          id?: string
          idempotency_key?: string | null
          kind: string
          milestone_id?: string | null
          note?: string | null
          original_transaction_id?: string | null
          payout_split_id?: string | null
          provider?: string
          provider_ref?: string | null
          release_part?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          auction_dispute_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          deal_id?: string
          error_message?: string | null
          fee?: number
          fx_quote_id?: string | null
          id?: string
          idempotency_key?: string | null
          kind?: string
          milestone_id?: string | null
          note?: string | null
          original_transaction_id?: string | null
          payout_split_id?: string | null
          provider?: string
          provider_ref?: string | null
          release_part?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deal_transactions_auction_dispute_id_fkey"
            columns: ["auction_dispute_id"]
            isOneToOne: false
            referencedRelation: "disputes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_fx_quote_id_fkey"
            columns: ["fx_quote_id"]
            isOneToOne: false
            referencedRelation: "fx_quotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_original_transaction_id_fkey"
            columns: ["original_transaction_id"]
            isOneToOne: false
            referencedRelation: "deal_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_original_transaction_id_fkey"
            columns: ["original_transaction_id"]
            isOneToOne: false
            referencedRelation: "finance_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_payout_split_id_fkey"
            columns: ["payout_split_id"]
            isOneToOne: false
            referencedRelation: "deal_payout_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      deals: {
        Row: {
          acceptance_criteria: string | null
          amount: number
          auction_lot_id: string | null
          auto_release_at: string | null
          auto_release_enabled: boolean
          buyer_id: string | null
          cancellation_conditions: string | null
          cancelled_at: string | null
          counterparty_email: string | null
          created_at: string
          created_by: string
          currency: string
          deal_link_id: string | null
          deal_type: Database["public"]["Enums"]["deal_type"]
          defects_liability_days: number
          delivered_at: string | null
          delivery_country: string | null
          description: string
          disputed_reason: string | null
          due_at: string | null
          estimated_delivery_at: string | null
          fee_override_by: string | null
          fee_override_flat: number | null
          fee_override_note: string | null
          fee_override_percent: number | null
          fee_payer: string
          frozen: boolean
          frozen_reason: string | null
          funding_mode: string
          handover_at: string | null
          id: string
          inspection_days: number
          invite_token: string
          partner_id: string | null
          partner_metadata: Json | null
          partner_mode: string | null
          partner_reference: string | null
          partner_return_url: string | null
          payment_deadline_at: string | null
          quantity: number
          ref: string
          refund_conditions: string | null
          refunded_amount: number
          released_at: string | null
          retention_percent: number
          retention_release_at: string | null
          retention_released_at: string | null
          revisions_included: number
          revisions_used: number
          risk_checked_at: string | null
          risk_level: string | null
          risk_score: number | null
          risk_summary: string | null
          seller_id: string | null
          shipped_at: string | null
          shipping_carrier: string | null
          shipping_responsibility: string
          shipping_status: string | null
          shipping_tracking: string | null
          status: string
          supplier_country: string | null
          terms_note: string | null
          terms_status: string
          terms_version: number
          title: string
          unit_price: number | null
          updated_at: string
          partner_deal_snapshot: Json | null
        }
        ComputedFields: "partner_deal_snapshot"
        Insert: {
          acceptance_criteria?: string | null
          amount: number
          auction_lot_id?: string | null
          auto_release_at?: string | null
          auto_release_enabled?: boolean
          buyer_id?: string | null
          cancellation_conditions?: string | null
          cancelled_at?: string | null
          counterparty_email?: string | null
          created_at?: string
          created_by: string
          currency?: string
          deal_link_id?: string | null
          deal_type?: Database["public"]["Enums"]["deal_type"]
          defects_liability_days?: number
          delivered_at?: string | null
          delivery_country?: string | null
          description?: string
          disputed_reason?: string | null
          due_at?: string | null
          estimated_delivery_at?: string | null
          fee_override_by?: string | null
          fee_override_flat?: number | null
          fee_override_note?: string | null
          fee_override_percent?: number | null
          fee_payer?: string
          frozen?: boolean
          frozen_reason?: string | null
          funding_mode?: string
          handover_at?: string | null
          id?: string
          inspection_days?: number
          invite_token?: string
          partner_id?: string | null
          partner_metadata?: Json | null
          partner_mode?: string | null
          partner_reference?: string | null
          partner_return_url?: string | null
          payment_deadline_at?: string | null
          quantity?: number
          ref?: string
          refund_conditions?: string | null
          refunded_amount?: number
          released_at?: string | null
          retention_percent?: number
          retention_release_at?: string | null
          retention_released_at?: string | null
          revisions_included?: number
          revisions_used?: number
          risk_checked_at?: string | null
          risk_level?: string | null
          risk_score?: number | null
          risk_summary?: string | null
          seller_id?: string | null
          shipped_at?: string | null
          shipping_carrier?: string | null
          shipping_responsibility?: string
          shipping_status?: string | null
          shipping_tracking?: string | null
          status?: string
          supplier_country?: string | null
          terms_note?: string | null
          terms_status?: string
          terms_version?: number
          title: string
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          acceptance_criteria?: string | null
          amount?: number
          auction_lot_id?: string | null
          auto_release_at?: string | null
          auto_release_enabled?: boolean
          buyer_id?: string | null
          cancellation_conditions?: string | null
          cancelled_at?: string | null
          counterparty_email?: string | null
          created_at?: string
          created_by?: string
          currency?: string
          deal_link_id?: string | null
          deal_type?: Database["public"]["Enums"]["deal_type"]
          defects_liability_days?: number
          delivered_at?: string | null
          delivery_country?: string | null
          description?: string
          disputed_reason?: string | null
          due_at?: string | null
          estimated_delivery_at?: string | null
          fee_override_by?: string | null
          fee_override_flat?: number | null
          fee_override_note?: string | null
          fee_override_percent?: number | null
          fee_payer?: string
          frozen?: boolean
          frozen_reason?: string | null
          funding_mode?: string
          handover_at?: string | null
          id?: string
          inspection_days?: number
          invite_token?: string
          partner_id?: string | null
          partner_metadata?: Json | null
          partner_mode?: string | null
          partner_reference?: string | null
          partner_return_url?: string | null
          payment_deadline_at?: string | null
          quantity?: number
          ref?: string
          refund_conditions?: string | null
          refunded_amount?: number
          released_at?: string | null
          retention_percent?: number
          retention_release_at?: string | null
          retention_released_at?: string | null
          revisions_included?: number
          revisions_used?: number
          risk_checked_at?: string | null
          risk_level?: string | null
          risk_score?: number | null
          risk_summary?: string | null
          seller_id?: string | null
          shipped_at?: string | null
          shipping_carrier?: string | null
          shipping_responsibility?: string
          shipping_status?: string | null
          shipping_tracking?: string | null
          status?: string
          supplier_country?: string | null
          terms_note?: string | null
          terms_status?: string
          terms_version?: number
          title?: string
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deals_auction_lot_id_fkey"
            columns: ["auction_lot_id"]
            isOneToOne: false
            referencedRelation: "auction_lots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_deal_link_id_fkey"
            columns: ["deal_link_id"]
            isOneToOne: false
            referencedRelation: "deal_links"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partner_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      dispute_evidence: {
        Row: {
          created_at: string
          dispute_id: string
          file_name: string | null
          file_path: string | null
          id: string
          note: string | null
          uploaded_by: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          dispute_id: string
          file_name?: string | null
          file_path?: string | null
          id?: string
          note?: string | null
          uploaded_by: string
        }
        Update: {
          created_at?: string
          dispute_id?: string
          file_name?: string | null
          file_path?: string | null
          id?: string
          note?: string | null
          uploaded_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "dispute_evidence_dispute_id_fkey"
            columns: ["dispute_id"]
            isOneToOne: false
            referencedRelation: "disputes"
            referencedColumns: ["id"]
          },
        ]
      }
      disputes: {
        Row: {
          buyer_percent: number | null
          created_at: string
          deal_id: string
          details: string
          evidence_deadline: string
          id: string
          milestone_id: string | null
          opened_by: string
          outcome: string | null
          proposed_at: string | null
          proposed_buyer_percent: number | null
          proposed_by: string | null
          proposed_note: string | null
          proposed_outcome: string | null
          reason: string
          resolution_deadline: string
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          response_deadline: string
          review_started_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          buyer_percent?: number | null
          created_at?: string
          deal_id: string
          details: string
          evidence_deadline: string
          id?: string
          milestone_id?: string | null
          opened_by: string
          outcome?: string | null
          proposed_at?: string | null
          proposed_buyer_percent?: number | null
          proposed_by?: string | null
          proposed_note?: string | null
          proposed_outcome?: string | null
          reason: string
          resolution_deadline: string
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          response_deadline: string
          review_started_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          buyer_percent?: number | null
          created_at?: string
          deal_id?: string
          details?: string
          evidence_deadline?: string
          id?: string
          milestone_id?: string | null
          opened_by?: string
          outcome?: string | null
          proposed_at?: string | null
          proposed_buyer_percent?: number | null
          proposed_by?: string | null
          proposed_note?: string | null
          proposed_outcome?: string | null
          reason?: string
          resolution_deadline?: string
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          response_deadline?: string
          review_started_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "disputes_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      fee_rules: {
        Row: {
          amount_from: number
          amount_to: number | null
          country: string | null
          currency: string
          id: string
          label: string
          max_fee: number | null
          min_fee: number
          percent: number
          provisional: boolean
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_from?: number
          amount_to?: number | null
          country?: string | null
          currency?: string
          id?: string
          label: string
          max_fee?: number | null
          min_fee?: number
          percent?: number
          provisional?: boolean
          sort_order?: number
          updated_at?: string
        }
        Update: {
          amount_from?: number
          amount_to?: number | null
          country?: string | null
          currency?: string
          id?: string
          label?: string
          max_fee?: number | null
          min_fee?: number
          percent?: number
          provisional?: boolean
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      finance_provider_credentials: {
        Row: {
          ciphertext: string
          environment: string
          field: string
          id: string
          iv: string
          last4: string
          proposal_id: string | null
          provider: string
          set_at: string
          set_by: string
          status: string
        }
        ComputedFields: never
        Insert: {
          ciphertext: string
          environment: string
          field: string
          id?: string
          iv: string
          last4: string
          proposal_id?: string | null
          provider: string
          set_at?: string
          set_by: string
          status?: string
        }
        Update: {
          ciphertext?: string
          environment?: string
          field?: string
          id?: string
          iv?: string
          last4?: string
          proposal_id?: string | null
          provider?: string
          set_at?: string
          set_by?: string
          status?: string
        }
        Relationships: []
      }
      finance_records: {
        Row: {
          actor_id: string
          created_at: string
          id: string
          idempotency_key: string
          kind: string
          payload: NonNullable<Json>
          reason: string
          subject_id: string
        }
        ComputedFields: never
        Insert: {
          actor_id: string
          created_at?: string
          id?: string
          idempotency_key: string
          kind: string
          payload?: NonNullable<Json>
          reason: string
          subject_id: string
        }
        Update: {
          actor_id?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          kind?: string
          payload?: NonNullable<Json>
          reason?: string
          subject_id?: string
        }
        Relationships: []
      }
      fx_quote_routes: {
        Row: {
          created_at: string
          deal_id: string
          fx_quote_id: string
          provider: string
          reasons: Json | null
          rule_version: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          deal_id: string
          fx_quote_id: string
          provider: string
          reasons?: Json | null
          rule_version?: string | null
        }
        Update: {
          created_at?: string
          deal_id?: string
          fx_quote_id?: string
          provider?: string
          reasons?: Json | null
          rule_version?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fx_quote_routes_fx_quote_id_fkey"
            columns: ["fx_quote_id"]
            isOneToOne: true
            referencedRelation: "fx_quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      fx_quotes: {
        Row: {
          breakdown: Json | null
          created_at: string
          created_by: string | null
          customer_amount: number
          customer_rate: number
          deal_id: string
          expires_at: string
          fee: number
          fx_spread: number
          id: string
          provider_amount: number
          provider_rate: number
          source_amount: number
          source_currency: string
          target_currency: string
          total: number
          used_at: string | null
          vat: number
        }
        ComputedFields: never
        Insert: {
          breakdown?: Json | null
          created_at?: string
          created_by?: string | null
          customer_amount: number
          customer_rate: number
          deal_id: string
          expires_at: string
          fee?: number
          fx_spread: number
          id?: string
          provider_amount: number
          provider_rate: number
          source_amount: number
          source_currency: string
          target_currency?: string
          total: number
          used_at?: string | null
          vat?: number
        }
        Update: {
          breakdown?: Json | null
          created_at?: string
          created_by?: string | null
          customer_amount?: number
          customer_rate?: number
          deal_id?: string
          expires_at?: string
          fee?: number
          fx_spread?: number
          id?: string
          provider_amount?: number
          provider_rate?: number
          source_amount?: number
          source_currency?: string
          target_currency?: string
          total?: number
          used_at?: string | null
          vat?: number
        }
        Relationships: [
          {
            foreignKeyName: "fx_quotes_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      fx_rates: {
        Row: {
          active: boolean
          code: string
          minor_units: number
          name: string
          provider_rate: number
          spread: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          code: string
          minor_units?: number
          name: string
          provider_rate: number
          spread?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          active?: boolean
          code?: string
          minor_units?: number
          name?: string
          provider_rate?: number
          spread?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      interest_register: {
        Row: {
          company: string | null
          consent_at: string
          country: string
          created_at: string
          email: string
          full_name: string
          id: string
          monthly_volume_band: string | null
          notice_version: string
          role: string
        }
        ComputedFields: never
        Insert: {
          company?: string | null
          consent_at: string
          country: string
          created_at?: string
          email: string
          full_name: string
          id?: string
          monthly_volume_band?: string | null
          notice_version: string
          role: string
        }
        Update: {
          company?: string | null
          consent_at?: string
          country?: string
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          monthly_volume_band?: string | null
          notice_version?: string
          role?: string
        }
        Relationships: []
      }
      kyc_documents: {
        Row: {
          created_at: string
          doc_type: string
          file_name: string
          file_path: string
          id: string
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          doc_type?: string
          file_name?: string
          file_path: string
          id?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          doc_type?: string
          file_name?: string
          file_path?: string
          id?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ledger_entries: {
        Row: {
          account: string
          created_at: string
          credit: number
          currency: string
          deal_id: string
          debit: number
          id: string
          reference: string | null
          transaction_id: string | null
        }
        ComputedFields: never
        Insert: {
          account: string
          created_at?: string
          credit?: number
          currency: string
          deal_id: string
          debit?: number
          id?: string
          reference?: string | null
          transaction_id?: string | null
        }
        Update: {
          account?: string
          created_at?: string
          credit?: number
          currency?: string
          deal_id?: string
          debit?: number
          id?: string
          reference?: string | null
          transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ledger_entries_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_entries_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "deal_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_entries_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "finance_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      lot_bidders: {
        Row: {
          deadline_at: string | null
          deal_id: string | null
          email: string
          id: string
          lot_id: string
          offered_at: string | null
          platform_handle: string
          price: number
          rank: number
          status: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          deadline_at?: string | null
          deal_id?: string | null
          email: string
          id?: string
          lot_id: string
          offered_at?: string | null
          platform_handle: string
          price: number
          rank: number
          status?: string
          user_id?: string | null
        }
        Update: {
          deadline_at?: string | null
          deal_id?: string | null
          email?: string
          id?: string
          lot_id?: string
          offered_at?: string | null
          platform_handle?: string
          price?: number
          rank?: number
          status?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lot_bidders_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lot_bidders_lot_id_fkey"
            columns: ["lot_id"]
            isOneToOne: false
            referencedRelation: "auction_lots"
            referencedColumns: ["id"]
          },
        ]
      }
      mfa_reset_requests: {
        Row: {
          completed_at: string | null
          created_at: string
          decided_at: string | null
          decided_by: string | null
          decision_note: string | null
          factors_removed: number | null
          id: string
          proposed_by: string
          reason: string
          sessions_error: string | null
          sessions_revoked_at: string | null
          status: string
          target_kind: string
          target_user_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          factors_removed?: number | null
          id?: string
          proposed_by: string
          reason: string
          sessions_error?: string | null
          sessions_revoked_at?: string | null
          status?: string
          target_kind?: string
          target_user_id: string
          updated_at?: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          factors_removed?: number | null
          id?: string
          proposed_by?: string
          reason?: string
          sessions_error?: string | null
          sessions_revoked_at?: string | null
          status?: string
          target_kind?: string
          target_user_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      notifications: {
        Row: {
          body: string | null
          created_at: string
          deal_id: string | null
          id: string
          kind: string
          read_at: string | null
          title: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body?: string | null
          created_at?: string
          deal_id?: string | null
          id?: string
          kind?: string
          read_at?: string | null
          title: string
          user_id: string
        }
        Update: {
          body?: string | null
          created_at?: string
          deal_id?: string | null
          id?: string
          kind?: string
          read_at?: string | null
          title?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_accounts: {
        Row: {
          created_at: string
          id: string
          name: string
          owner_id: string
          status: string
          updated_at: string
          webhook_secret: string | null
          webhook_url: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          owner_id: string
          status?: string
          updated_at?: string
          webhook_secret?: string | null
          webhook_url?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          owner_id?: string
          status?: string
          updated_at?: string
          webhook_secret?: string | null
          webhook_url?: string | null
        }
        Relationships: []
      }
      partner_api_keys: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          key_hash: string
          label: string | null
          last_used_at: string | null
          mode: string
          partner_id: string
          prefix: string
          revoked_at: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          key_hash: string
          label?: string | null
          last_used_at?: string | null
          mode?: string
          partner_id: string
          prefix: string
          revoked_at?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          key_hash?: string
          label?: string | null
          last_used_at?: string | null
          mode?: string
          partner_id?: string
          prefix?: string
          revoked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "partner_api_keys_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partner_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_idempotency: {
        Row: {
          created_at: string
          idem_key: string
          partner_id: string
          request_hash: string
          response: NonNullable<Json>
          status: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          idem_key: string
          partner_id: string
          request_hash: string
          response: NonNullable<Json>
          status: number
        }
        Update: {
          created_at?: string
          idem_key?: string
          partner_id?: string
          request_hash?: string
          response?: NonNullable<Json>
          status?: number
        }
        Relationships: [
          {
            foreignKeyName: "partner_idempotency_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partner_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_request_log: {
        Row: {
          created_at: string
          id: number
          key_id: string | null
          method: string
          partner_id: string
          path: string
          status: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          key_id?: string | null
          method: string
          partner_id: string
          path: string
          status: number
        }
        Update: {
          created_at?: string
          id?: number
          key_id?: string | null
          method?: string
          partner_id?: string
          path?: string
          status?: number
        }
        Relationships: [
          {
            foreignKeyName: "partner_request_log_key_id_fkey"
            columns: ["key_id"]
            isOneToOne: false
            referencedRelation: "partner_api_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partner_request_log_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partner_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_webhook_events: {
        Row: {
          attempts: number
          created_at: string
          deal_id: string | null
          delivered_at: string | null
          id: string
          last_error: string | null
          last_status: number | null
          next_attempt_at: string
          partner_id: string
          payload: NonNullable<Json>
          status: string
          type: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          created_at?: string
          deal_id?: string | null
          delivered_at?: string | null
          id?: string
          last_error?: string | null
          last_status?: number | null
          next_attempt_at?: string
          partner_id: string
          payload: NonNullable<Json>
          status?: string
          type: string
        }
        Update: {
          attempts?: number
          created_at?: string
          deal_id?: string | null
          delivered_at?: string | null
          id?: string
          last_error?: string | null
          last_status?: number | null
          next_attempt_at?: string
          partner_id?: string
          payload?: NonNullable<Json>
          status?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_webhook_events_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partner_webhook_events_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partner_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      party_risk_ratings: {
        Row: {
          computed_at: string
          edd_required: boolean
          factors: NonNullable<Json>
          id: string
          last_screened_at: string | null
          level: string
          next_rescreen_at: string
          score: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          computed_at?: string
          edd_required?: boolean
          factors?: NonNullable<Json>
          id?: string
          last_screened_at?: string | null
          level: string
          next_rescreen_at?: string
          score: number
          user_id: string
        }
        Update: {
          computed_at?: string
          edd_required?: boolean
          factors?: NonNullable<Json>
          id?: string
          last_screened_at?: string | null
          level?: string
          next_rescreen_at?: string
          score?: number
          user_id?: string
        }
        Relationships: []
      }
      payout_accounts: {
        Row: {
          account_name: string
          bank_name: string
          country: string
          created_at: string
          currency: string | null
          iban: string
          updated_at: string
          user_id: string
          verified: boolean
        }
        ComputedFields: never
        Insert: {
          account_name: string
          bank_name: string
          country: string
          created_at?: string
          currency?: string | null
          iban: string
          updated_at?: string
          user_id: string
          verified?: boolean
        }
        Update: {
          account_name?: string
          bank_name?: string
          country?: string
          created_at?: string
          currency?: string | null
          iban?: string
          updated_at?: string
          user_id?: string
          verified?: boolean
        }
        Relationships: []
      }
      platform_settings: {
        Row: {
          aml_rules: NonNullable<Json>
          auctions_enabled: boolean
          cross_provider_settlement: boolean
          customer_mfa_release_threshold_sar: number | null
          id: boolean
          new_deals_enabled: boolean
          notice_active: boolean
          notice_ar: string
          notice_en: string
          notice_tone: string
          record_retention_years: number
          routing_mode: string
          staff_mfa_break_glass_until: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          aml_rules?: NonNullable<Json>
          auctions_enabled?: boolean
          cross_provider_settlement?: boolean
          customer_mfa_release_threshold_sar?: number | null
          id?: boolean
          new_deals_enabled?: boolean
          notice_active?: boolean
          notice_ar?: string
          notice_en?: string
          notice_tone?: string
          record_retention_years?: number
          routing_mode?: string
          staff_mfa_break_glass_until?: string | null
          updated_at?: string
        }
        Update: {
          aml_rules?: NonNullable<Json>
          auctions_enabled?: boolean
          cross_provider_settlement?: boolean
          customer_mfa_release_threshold_sar?: number | null
          id?: boolean
          new_deals_enabled?: boolean
          notice_active?: boolean
          notice_ar?: string
          notice_en?: string
          notice_tone?: string
          record_retention_years?: number
          routing_mode?: string
          staff_mfa_break_glass_until?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          account_state: string
          account_type: string
          address: string | null
          country: string | null
          created_at: string
          date_of_birth: string | null
          full_name: string | null
          id: string
          id_number: string | null
          id_type: string | null
          nationality: string | null
          nationality_code: string | null
          organises_auctions: boolean
          pdpl_consent_at: string | null
          phone: string | null
          updated_at: string
          verification_status: string
          whatsapp_opt_in: boolean
          whatsapp_opt_in_at: string | null
        }
        ComputedFields: never
        Insert: {
          account_state?: string
          account_type?: string
          address?: string | null
          country?: string | null
          created_at?: string
          date_of_birth?: string | null
          full_name?: string | null
          id: string
          id_number?: string | null
          id_type?: string | null
          nationality?: string | null
          nationality_code?: string | null
          organises_auctions?: boolean
          pdpl_consent_at?: string | null
          phone?: string | null
          updated_at?: string
          verification_status?: string
          whatsapp_opt_in?: boolean
          whatsapp_opt_in_at?: string | null
        }
        Update: {
          account_state?: string
          account_type?: string
          address?: string | null
          country?: string | null
          created_at?: string
          date_of_birth?: string | null
          full_name?: string | null
          id?: string
          id_number?: string | null
          id_type?: string | null
          nationality?: string | null
          nationality_code?: string | null
          organises_auctions?: boolean
          pdpl_consent_at?: string | null
          phone?: string | null
          updated_at?: string
          verification_status?: string
          whatsapp_opt_in?: boolean
          whatsapp_opt_in_at?: string | null
        }
        Relationships: []
      }
      provider_payments: {
        Row: {
          amount_minor: number | null
          created_at: string
          currency: string | null
          deal_id: string | null
          environment: string
          fx_quote_id: string | null
          id: string
          milestone_id: string | null
          provider: string
          provider_payment_id: string
          provider_status: string | null
          reason: string | null
          response: NonNullable<Json>
          source: string | null
          status: string
          transaction_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_minor?: number | null
          created_at?: string
          currency?: string | null
          deal_id?: string | null
          environment?: string
          fx_quote_id?: string | null
          id?: string
          milestone_id?: string | null
          provider: string
          provider_payment_id: string
          provider_status?: string | null
          reason?: string | null
          response?: NonNullable<Json>
          source?: string | null
          status: string
          transaction_id?: string | null
          updated_at?: string
        }
        Update: {
          amount_minor?: number | null
          created_at?: string
          currency?: string | null
          deal_id?: string | null
          environment?: string
          fx_quote_id?: string | null
          id?: string
          milestone_id?: string | null
          provider?: string
          provider_payment_id?: string
          provider_status?: string | null
          reason?: string | null
          response?: NonNullable<Json>
          source?: string | null
          status?: string
          transaction_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      provider_webhook_events: {
        Row: {
          environment: string
          event_id: string
          event_type: string
          id: string
          outcome: string
          payload: NonNullable<Json>
          provider: string
          provider_payment_id: string | null
          received_at: string
        }
        ComputedFields: never
        Insert: {
          environment?: string
          event_id: string
          event_type: string
          id?: string
          outcome?: string
          payload?: NonNullable<Json>
          provider: string
          provider_payment_id?: string | null
          received_at?: string
        }
        Update: {
          environment?: string
          event_id?: string
          event_type?: string
          id?: string
          outcome?: string
          payload?: NonNullable<Json>
          provider?: string
          provider_payment_id?: string | null
          received_at?: string
        }
        Relationships: []
      }
      risk_flags: {
        Row: {
          created_at: string
          deal_id: string | null
          factors: NonNullable<Json>
          id: string
          level: string
          note: string | null
          status: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          deal_id?: string | null
          factors?: NonNullable<Json>
          id?: string
          level: string
          note?: string | null
          status?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          deal_id?: string | null
          factors?: NonNullable<Json>
          id?: string
          level?: string
          note?: string | null
          status?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "risk_flags_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
        ]
      }
      sec_audit_secret: {
        Row: {
          id: boolean
          pepper: string
        }
        ComputedFields: never
        Insert: {
          id?: boolean
          pepper: string
        }
        Update: {
          id?: boolean
          pepper?: string
        }
        Relationships: []
      }
      sec_rate_limit_events: {
        Row: {
          bucket: string
          created_at: string
          id: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bucket: string
          created_at?: string
          id?: number
          user_id: string
        }
        Update: {
          bucket?: string
          created_at?: string
          id?: number
          user_id?: string
        }
        Relationships: []
      }
      sec_staff_sessions: {
        Row: {
          expired_at: string | null
          first_seen: string
          last_seen: string
          session_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          expired_at?: string | null
          first_seen?: string
          last_seen?: string
          session_id: string
          user_id: string
        }
        Update: {
          expired_at?: string | null
          first_seen?: string
          last_seen?: string
          session_id?: string
          user_id?: string
        }
        Relationships: []
      }
      support_requests: {
        Row: {
          assignee_id: string | null
          created_at: string
          email: string
          id: string
          request_id: string | null
          source: string
          staff_note: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          assignee_id?: string | null
          created_at?: string
          email: string
          id?: string
          request_id?: string | null
          source?: string
          staff_note?: string
          status?: string
          updated_at?: string
        }
        Update: {
          assignee_id?: string | null
          created_at?: string
          email?: string
          id?: string
          request_id?: string | null
          source?: string
          staff_note?: string
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      survey_responses: {
        Row: {
          channel: string[]
          comment: string
          country: string
          created_at: string
          cross_border: string | null
          current_method: string[]
          deal_size: string
          deals_per_year: string | null
          fee_ok: string
          heard_of: string[]
          id: string
          lang: string
          other_answers: NonNullable<Json>
          pilot_email: string | null
          problems: string[]
          respondent: string
          source: string
          unknown_party: string
          would_use: string
        }
        ComputedFields: never
        Insert: {
          channel?: string[]
          comment?: string
          country: string
          created_at?: string
          cross_border?: string | null
          current_method: string[]
          deal_size: string
          deals_per_year?: string | null
          fee_ok: string
          heard_of?: string[]
          id?: string
          lang?: string
          other_answers?: NonNullable<Json>
          pilot_email?: string | null
          problems?: string[]
          respondent: string
          source?: string
          unknown_party: string
          would_use: string
        }
        Update: {
          channel?: string[]
          comment?: string
          country?: string
          created_at?: string
          cross_border?: string | null
          current_method?: string[]
          deal_size?: string
          deals_per_year?: string | null
          fee_ok?: string
          heard_of?: string[]
          id?: string
          lang?: string
          other_answers?: NonNullable<Json>
          pilot_email?: string | null
          problems?: string[]
          respondent?: string
          source?: string
          unknown_party?: string
          would_use?: string
        }
        Relationships: []
      }
      tax_invoices: {
        Row: {
          credit_note_of: string | null
          currency: string
          deal_id: string
          fee: number
          id: string
          invoice_number: string
          issued_at: string
          lines: Json | null
          milestone_id: string | null
          total: number
          vat: number
          vat_rate: number
        }
        ComputedFields: never
        Insert: {
          credit_note_of?: string | null
          currency?: string
          deal_id: string
          fee: number
          id?: string
          invoice_number?: string
          issued_at?: string
          lines?: Json | null
          milestone_id?: string | null
          total: number
          vat: number
          vat_rate: number
        }
        Update: {
          credit_note_of?: string | null
          currency?: string
          deal_id?: string
          fee?: number
          id?: string
          invoice_number?: string
          issued_at?: string
          lines?: Json | null
          milestone_id?: string | null
          total?: number
          vat?: number
          vat_rate?: number
        }
        Relationships: [
          {
            foreignKeyName: "tax_invoices_credit_note_of_fkey"
            columns: ["credit_note_of"]
            isOneToOne: false
            referencedRelation: "tax_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_invoices_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tax_invoices_milestone_id_fkey"
            columns: ["milestone_id"]
            isOneToOne: false
            referencedRelation: "deal_milestones"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      vat_rates: {
        Row: {
          country_code: string
          provisional: boolean
          rate: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country_code: string
          provisional?: boolean
          rate: number
          updated_at?: string
        }
        Update: {
          country_code?: string
          provisional?: boolean
          rate?: number
          updated_at?: string
        }
        Relationships: []
      }
      whatsapp_outbox: {
        Row: {
          body: string
          created_at: string
          deal_id: string | null
          error: string | null
          event: string
          id: string
          params: NonNullable<Json>
          phone_last4: string | null
          provider_message_id: string | null
          sent_at: string | null
          status: string
          template: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          deal_id?: string | null
          error?: string | null
          event: string
          id?: string
          params?: NonNullable<Json>
          phone_last4?: string | null
          provider_message_id?: string | null
          sent_at?: string | null
          status: string
          template?: string | null
          user_id: string
        }
        Update: {
          body?: string
          created_at?: string
          deal_id?: string | null
          error?: string | null
          event?: string
          id?: string
          params?: NonNullable<Json>
          phone_last4?: string | null
          provider_message_id?: string | null
          sent_at?: string | null
          status?: string
          template?: string | null
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      finance_transactions: {
        Row: {
          amount: string | null
          buyer_id: string | null
          created_at: string | null
          currency: string | null
          deal_id: string | null
          deal_ref: string | null
          environment: string | null
          fee: string | null
          fx_quote_id: string | null
          id: string | null
          kind: string | null
          milestone_id: string | null
          operational_status: string | null
          original_transaction_id: string | null
          payout_split_id: string | null
          provider: string | null
          provider_ref: string | null
          route_provider: string | null
          route_rule_version: string | null
          seller_id: string | null
          status: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "deal_transactions_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_fx_quote_id_fkey"
            columns: ["fx_quote_id"]
            isOneToOne: false
            referencedRelation: "fx_quotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_original_transaction_id_fkey"
            columns: ["original_transaction_id"]
            isOneToOne: false
            referencedRelation: "deal_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_original_transaction_id_fkey"
            columns: ["original_transaction_id"]
            isOneToOne: false
            referencedRelation: "finance_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deal_transactions_payout_split_id_fkey"
            columns: ["payout_split_id"]
            isOneToOne: false
            referencedRelation: "deal_payout_splits"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      advance_auction_bidder: {
        Args: { _decliner?: string; _lot: string }
        Returns: Json
      }
      aml_cancel_pending_deal: {
        Args: {
          _actor: string
          _deal: string
          _note: string
          _refund_key: string
          _staff?: boolean
        }
        Returns: Json
      }
      aml_case_assign: {
        Args: { _actor: string; _assignee: string; _case: string }
        Returns: undefined
      }
      aml_case_create: {
        Args: {
          _actor: string
          _origin: string
          _subject: string
          _title: string
        }
        Returns: string
      }
      aml_case_decide: {
        Args: {
          _actor: string
          _approve: boolean
          _case: string
          _note: string
          _version: number
        }
        Returns: Json
      }
      aml_case_propose: {
        Args: {
          _actor: string
          _case: string
          _decision: string
          _reason: string
        }
        Returns: number
      }
      aml_case_refund_only_deals: { Args: { _case: string }; Returns: string[] }
      aml_case_set_status: {
        Args: {
          _actor: string
          _case: string
          _reason: string
          _status: string
        }
        Returns: undefined
      }
      aml_case_staff_check: { Args: { _actor: string }; Returns: undefined }
      aml_case_touch: { Args: { _case: string }; Returns: undefined }
      aml_deal_auto_release_blocked: {
        Args: { _deal: string }
        Returns: boolean
      }
      aml_deal_on_hold: { Args: { _deal: string }; Returns: boolean }
      aml_decision_allowed: {
        Args: {
          _decision: string
          c: Omit<
            Database["public"]["Tables"]["aml_cases"]["Row"],
            Database["public"]["Tables"]["aml_cases"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      aml_install_state: { Args: Record<PropertyKey, never>; Returns: string }
      aml_installed: { Args: Record<PropertyKey, never>; Returns: boolean }
      aml_list_decide: {
        Args: {
          _actor: string
          _approve: boolean
          _note: string
          _upload: string
        }
        Returns: Json
      }
      aml_list_stage: {
        Args: {
          _actor: string
          _file_name: string
          _list_code: string
          _mode: string
          _reason: string
          _rows: Json
          _sha256: string
        }
        Returns: string
      }
      aml_open_screening_case: {
        Args: { _screening: string; _subject: string; _title: string }
        Returns: string
      }
      aml_parties_due: {
        Args: { _limit: number }
        Returns: {
          user_id: string
        }[]
      }
      aml_party_confirmed: { Args: { _user: string }; Returns: boolean }
      aml_party_frozen: { Args: { _user: string }; Returns: boolean }
      aml_party_on_hold: { Args: { _user: string }; Returns: boolean }
      aml_refund_frozen: { Args: { _deal: string }; Returns: boolean }
      aml_refund_only_deals: {
        Args: {
          c: Omit<
            Database["public"]["Tables"]["aml_cases"]["Row"],
            Database["public"]["Tables"]["aml_cases"]["ComputedFields"]
          >
        }
        Returns: string[]
      }
      aml_staff_reader: { Args: { _uid: string }; Returns: boolean }
      apply_cancellation_refund: {
        Args: {
          _actor: string
          _decision_note: string
          _fee: number
          _fee_currency: string
          _fee_key: string
          _fee_policy: string
          _fee_total: number
          _funding: string
          _note: string
          _proposal_version: number
          _refund_amount: number
          _refund_currency: string
          _refund_key: string
          _request: string
        }
        Returns: Json
      }
      apply_staff_aal2_policy: { Args: { _table: unknown }; Returns: undefined }
      auction_can_read_lot: { Args: { lid: string }; Returns: boolean }
      auction_is_organiser: { Args: { aid: string }; Returns: boolean }
      auction_is_verified_business: { Args: { uid: string }; Returns: boolean }
      auction_offer_bidder: { Args: { _bidder: string }; Returns: Json }
      auction_owner_by_email: {
        Args: { _actor: string; _auction: string; _email: string }
        Returns: string
      }
      auction_require_beneficiary: {
        Args: { cur: string; uid: string }
        Returns: undefined
      }
      claim_auction_invite: {
        Args: { _token: string; _user: string }
        Returns: string
      }
      create_auction_release: {
        Args: {
          _actor_id?: string
          _buyer_percent?: number
          _deal_id: string
          _dispute_id?: string
          _note?: string
          _outcome?: string
        }
        Returns: {
          id: string
        }[]
      }
      decline_auction_deal: {
        Args: { _buyer: string; _deal: string }
        Returns: Json
      }
      demo_quiet: { Args: Record<PropertyKey, never>; Returns: boolean }
      demo_reset_active: { Args: Record<PropertyKey, never>; Returns: boolean }
      finance_append_record: {
        Args: {
          _actor: string
          _key: string
          _kind: string
          _payload: Json
          _reason: string
          _subject: string
        }
        Returns: string
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      iban_is_valid: { Args: { _iban: string }; Returns: boolean }
      mfa_is_staff: { Args: { _u: string }; Returns: boolean }
      mfa_reset_decide: {
        Args: {
          _actor: string
          _approve: boolean
          _note: string
          _request: string
        }
        Returns: Json
      }
      mfa_reset_propose: {
        Args: { _actor: string; _reason: string; _target: string }
        Returns: string
      }
      partner_deal_snapshot: {
        Args: {
          d: Omit<
            Database["public"]["Tables"]["deals"]["Row"],
            Database["public"]["Tables"]["deals"]["ComputedFields"]
          >
        }
        Returns: Json
      }
      partner_emit: {
        Args: { _data: Json; _deal: string; _partner: string; _type: string }
        Returns: undefined
      }
      record_auction_winner: {
        Args: { _actor: string; _bidders: Json; _lot: string }
        Returns: Json
      }
      relationship_end: { Args: { _user: string }; Returns: string }
      request_buyer_release: {
        Args: {
          _actor: string
          _amount: number
          _currency: string
          _deal: string
          _fee: number
          _key: string
          _note: string
          _provider: string
        }
        Returns: Json
      }
      reserve_auction_funding: {
        Args: {
          _buyer: string
          _deal: string
          _note: string
          _provider: string
          _quote: string
        }
        Returns: string
      }
      reset_demo_data: { Args: { _actor: string }; Returns: Json }
      retention_expired: { Args: { _users: string[] }; Returns: boolean }
      retention_years: { Args: Record<PropertyKey, never>; Returns: number }
      revoke_user_sessions: { Args: { _user: string }; Returns: number }
      run_auto_release: { Args: Record<PropertyKey, never>; Returns: number }
      sec_audit_pepper: { Args: Record<PropertyKey, never>; Returns: string }
      sec_cron_secret_to_vault: {
        Args: { _secret_name?: string }
        Returns: number
      }
      sec_has_delivery_evidence: { Args: { _deal: string }; Returns: boolean }
      sec_mask_pii: { Args: { j: Json }; Returns: Json }
      sec_pii_hash: { Args: { v: string }; Returns: string }
      sec_rate_limit_hit: {
        Args: {
          _bucket: string
          _limit: number
          _user: string
          _window_seconds: number
        }
        Returns: boolean
      }
      sec_staff_session_touch: {
        Args: { _idle_seconds: number; _session: string; _user: string }
        Returns: boolean
      }
      staff_account_state: {
        Args: { _actor: string; _reason: string; _state: string; _user: string }
        Returns: undefined
      }
      staff_control_audit: {
        Args: {
          _action: string
          _actor: string
          _entity: string
          _id: string
          _new: Json
          _old: Json
          _reason: string
        }
        Returns: undefined
      }
      staff_edit_auction_split: {
        Args: {
          _actor: string
          _lot: string
          _organiser: number
          _reason: string
        }
        Returns: undefined
      }
      staff_operational_update: {
        Args: {
          _action: string
          _actor: string
          _deal: string
          _reason: string
          _value: string
        }
        Returns: undefined
      }
      staff_save_auction_settings: {
        Args: { _actor: string; _reason: string; _settings: Json }
        Returns: undefined
      }
      staff_save_platform_settings: {
        Args: { _actor: string; _reason: string; _settings: Json }
        Returns: undefined
      }
      staff_search_email: {
        Args: { _actor: string; _query: string }
        Returns: {
          email: string
          id: string
        }[]
      }
      staff_session_ok: { Args: Record<PropertyKey, never>; Returns: boolean }
      staff_set_level: {
        Args: {
          _actor: string
          _level: string
          _reason: string
          _target: string
        }
        Returns: string
      }
      staff_update_support_request: {
        Args: {
          _actor: string
          _assignee: string
          _id: string
          _note: string
          _reason: string
          _status: string
        }
        Returns: undefined
      }
      sweep_auction_deadlines: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
    }
    Enums: {
      app_role:
        | "admin"
        | "staff"
        | "support"
        | "finance"
        | "compliance"
        | "super_admin"
      deal_type: "goods" | "services" | "contracting" | "freelance" | "auction"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: [
        "admin",
        "staff",
        "support",
        "finance",
        "compliance",
        "super_admin",
      ],
      deal_type: ["goods", "services", "contracting", "freelance", "auction"],
    },
  },
} as const
