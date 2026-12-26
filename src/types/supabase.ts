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
    PostgrestVersion: "14.5"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      AssignmentCellComments: {
        Row: {
          comment: string
          created_at: string
          date: string
          id: number
          project_id: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          comment: string
          created_at?: string
          date: string
          id?: number
          project_id: number
          updated_at?: string
        }
        Update: {
          comment?: string
          created_at?: string
          date?: string
          id?: number
          project_id?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "AssignmentCellComments_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "AssignmentCellComments_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      Assignments: {
        Row: {
          assignment_order: number | null
          created_at: string | null
          date: string | null
          id: number
          planned_count: number | null
          projectId: number | null
          projectTaskId: number | null
          substitute_for_date: string | null
          title: string | null
          workerId: number | null
        }
        ComputedFields: never
        Insert: {
          assignment_order?: number | null
          created_at?: string | null
          date?: string | null
          id?: number
          planned_count?: number | null
          projectId?: number | null
          projectTaskId?: number | null
          substitute_for_date?: string | null
          title?: string | null
          workerId?: number | null
        }
        Update: {
          assignment_order?: number | null
          created_at?: string | null
          date?: string | null
          id?: number
          planned_count?: number | null
          projectId?: number | null
          projectTaskId?: number | null
          substitute_for_date?: string | null
          title?: string | null
          workerId?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "Assignments_projectId_fkey"
            columns: ["projectId"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Assignments_projectId_fkey"
            columns: ["projectId"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Assignments_projectTaskId_fkey"
            columns: ["projectTaskId"]
            isOneToOne: false
            referencedRelation: "project_tasks_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Assignments_projectTaskId_fkey"
            columns: ["projectTaskId"]
            isOneToOne: false
            referencedRelation: "ProjectTasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Assignments_workerId_fkey"
            columns: ["workerId"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Assignments_workerId_fkey"
            columns: ["workerId"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      CertificationNames: {
        Row: {
          created_at: string | null
          id: number
          name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: number
          name: string
        }
        Update: {
          created_at?: string | null
          id?: number
          name?: string
        }
        Relationships: []
      }
      client_errors: {
        Row: {
          app_version: string | null
          auth_user_id: string | null
          code: string | null
          context: string | null
          created_at: string
          fingerprint: string
          first_at: string
          id: number
          kind: string
          last_at: string
          message: string
          occurred_on: string
          occurrences: number
          screen: string | null
          sender_id: string
          stack: string | null
          user_agent: string | null
          user_name: string | null
        }
        ComputedFields: never
        Insert: {
          app_version?: string | null
          auth_user_id?: string | null
          code?: string | null
          context?: string | null
          created_at?: string
          fingerprint: string
          first_at: string
          id?: number
          kind: string
          last_at: string
          message: string
          occurred_on: string
          occurrences?: number
          screen?: string | null
          sender_id: string
          stack?: string | null
          user_agent?: string | null
          user_name?: string | null
        }
        Update: {
          app_version?: string | null
          auth_user_id?: string | null
          code?: string | null
          context?: string | null
          created_at?: string
          fingerprint?: string
          first_at?: string
          id?: number
          kind?: string
          last_at?: string
          message?: string
          occurred_on?: string
          occurrences?: number
          screen?: string | null
          sender_id?: string
          stack?: string | null
          user_agent?: string | null
          user_name?: string | null
        }
        Relationships: []
      }
      coating_system_abbreviations: {
        Row: {
          abbreviation_id: number
          coating_system_id: number
          created_at: string
        }
        ComputedFields: never
        Insert: {
          abbreviation_id: number
          coating_system_id: number
          created_at?: string
        }
        Update: {
          abbreviation_id?: number
          coating_system_id?: number
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "coating_system_abbreviations_abbreviation_id_fkey"
            columns: ["abbreviation_id"]
            isOneToOne: false
            referencedRelation: "paint_abbreviations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coating_system_abbreviations_coating_system_id_fkey"
            columns: ["coating_system_id"]
            isOneToOne: false
            referencedRelation: "coating_systems"
            referencedColumns: ["id"]
          },
        ]
      }
      coating_system_steps: {
        Row: {
          coat_count: number
          coating_system_id: number
          created_at: string
          id: number
          process_role_id: number
          product_id: number
          step_order: number
          usage_basis: string | null
          usage_rate: number | null
          usage_unit: string | null
        }
        ComputedFields: never
        Insert: {
          coat_count?: number
          coating_system_id: number
          created_at?: string
          id?: number
          process_role_id: number
          product_id: number
          step_order: number
          usage_basis?: string | null
          usage_rate?: number | null
          usage_unit?: string | null
        }
        Update: {
          coat_count?: number
          coating_system_id?: number
          created_at?: string
          id?: number
          process_role_id?: number
          product_id?: number
          step_order?: number
          usage_basis?: string | null
          usage_rate?: number | null
          usage_unit?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "coating_system_steps_coating_system_id_fkey"
            columns: ["coating_system_id"]
            isOneToOne: false
            referencedRelation: "coating_systems"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coating_system_steps_process_role_id_fkey"
            columns: ["process_role_id"]
            isOneToOne: false
            referencedRelation: "paint_process_roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coating_system_steps_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "coating_system_steps_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
        ]
      }
      coating_system_variants: {
        Row: {
          application_method: string | null
          area_max: number | null
          area_min: number | null
          coating_system_id: number
          created_at: string
          finish_type: string | null
          id: number
          jis_a6909_compliant: boolean
          joint_type: string | null
          material_labor_price: number | null
          process_count: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          application_method?: string | null
          area_max?: number | null
          area_min?: number | null
          coating_system_id: number
          created_at?: string
          finish_type?: string | null
          id?: number
          jis_a6909_compliant?: boolean
          joint_type?: string | null
          material_labor_price?: number | null
          process_count?: number | null
          updated_at?: string
        }
        Update: {
          application_method?: string | null
          area_max?: number | null
          area_min?: number | null
          coating_system_id?: number
          created_at?: string
          finish_type?: string | null
          id?: number
          jis_a6909_compliant?: boolean
          joint_type?: string | null
          material_labor_price?: number | null
          process_count?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "coating_system_variants_coating_system_id_fkey"
            columns: ["coating_system_id"]
            isOneToOne: false
            referencedRelation: "coating_systems"
            referencedColumns: ["id"]
          },
        ]
      }
      coating_systems: {
        Row: {
          created_at: string
          deleted_at: string | null
          description: string | null
          id: number
          name: string
          primary_product_id: number | null
          target_use: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: number
          name: string
          primary_product_id?: number | null
          target_use?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: number
          name?: string
          primary_product_id?: number | null
          target_use?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "coating_systems_primary_product_id_fkey"
            columns: ["primary_product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "coating_systems_primary_product_id_fkey"
            columns: ["primary_product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
        ]
      }
      CompanyHolidays: {
        Row: {
          created_at: string
          date: string
          description: string | null
          id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          date: string
          description?: string | null
          id?: number
        }
        Update: {
          created_at?: string
          date?: string
          description?: string | null
          id?: number
        }
        Relationships: []
      }
      cost_settings: {
        Row: {
          estimate_ninku_price: number | null
          hourly_wage: number
          id: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          estimate_ninku_price?: number | null
          hourly_wage: number
          id?: number
          updated_at?: string
        }
        Update: {
          estimate_ninku_price?: number | null
          hourly_wage?: number
          id?: number
          updated_at?: string
        }
        Relationships: []
      }
      Customers: {
        Row: {
          address: string | null
          contactPerson: string | null
          created_at: string
          id: number
          name: string | null
          phone: string | null
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          contactPerson?: string | null
          created_at?: string
          id?: number
          name?: string | null
          phone?: string | null
        }
        Update: {
          address?: string | null
          contactPerson?: string | null
          created_at?: string
          id?: number
          name?: string | null
          phone?: string | null
        }
        Relationships: []
      }
      departments: {
        Row: {
          created_at: string
          display_order: number
          head_title: string | null
          head_worker_id: number | null
          id: number
          is_active: boolean
          name: string
          parent_id: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          display_order?: number
          head_title?: string | null
          head_worker_id?: number | null
          id?: never
          is_active?: boolean
          name: string
          parent_id?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_order?: number
          head_title?: string | null
          head_worker_id?: number | null
          id?: never
          is_active?: boolean
          name?: string
          parent_id?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "departments_head_worker_id_fkey"
            columns: ["head_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "departments_head_worker_id_fkey"
            columns: ["head_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "departments_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
      estimate_item_costs: {
        Row: {
          coating_system_id: number | null
          coating_system_name: string | null
          created_at: string
          estimate_id: number
          estimate_item_id: number
          is_no_cost: boolean
          other_costs: NonNullable<Json>
          paint_area: number | null
          steps: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          coating_system_id?: number | null
          coating_system_name?: string | null
          created_at?: string
          estimate_id: number
          estimate_item_id: number
          is_no_cost?: boolean
          other_costs?: NonNullable<Json>
          paint_area?: number | null
          steps?: NonNullable<Json>
        }
        Update: {
          coating_system_id?: number | null
          coating_system_name?: string | null
          created_at?: string
          estimate_id?: number
          estimate_item_id?: number
          is_no_cost?: boolean
          other_costs?: NonNullable<Json>
          paint_area?: number | null
          steps?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "estimate_item_costs_coating_system_id_fkey"
            columns: ["coating_system_id"]
            isOneToOne: false
            referencedRelation: "coating_systems"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_item_costs_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "estimates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_item_costs_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "v_estimate_category_totals"
            referencedColumns: ["estimate_id"]
          },
          {
            foreignKeyName: "estimate_item_costs_estimate_item_id_fkey"
            columns: ["estimate_item_id"]
            isOneToOne: true
            referencedRelation: "estimate_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_item_costs_estimate_item_id_fkey"
            columns: ["estimate_item_id"]
            isOneToOne: true
            referencedRelation: "v_estimate_category_totals"
            referencedColumns: ["category_item_id"]
          },
        ]
      }
      estimate_items: {
        Row: {
          amount: number | null
          category_symbol: string | null
          created_at: string
          estimate_id: number
          id: number
          item_type: string
          linked_category_item_id: number | null
          linked_sheet_id: string | null
          name: string
          note: string | null
          parent_id: number | null
          quantity: number | null
          sheet_id: string | null
          sort_order: number
          spec: string | null
          unit: string | null
          unit_price: number | null
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          category_symbol?: string | null
          created_at?: string
          estimate_id: number
          id?: number
          item_type: string
          linked_category_item_id?: number | null
          linked_sheet_id?: string | null
          name: string
          note?: string | null
          parent_id?: number | null
          quantity?: number | null
          sheet_id?: string | null
          sort_order?: number
          spec?: string | null
          unit?: string | null
          unit_price?: number | null
        }
        Update: {
          amount?: number | null
          category_symbol?: string | null
          created_at?: string
          estimate_id?: number
          id?: number
          item_type?: string
          linked_category_item_id?: number | null
          linked_sheet_id?: string | null
          name?: string
          note?: string | null
          parent_id?: number | null
          quantity?: number | null
          sheet_id?: string | null
          sort_order?: number
          spec?: string | null
          unit?: string | null
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "estimate_items_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "estimates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_items_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "v_estimate_category_totals"
            referencedColumns: ["estimate_id"]
          },
          {
            foreignKeyName: "estimate_items_linked_category_item_id_fkey"
            columns: ["linked_category_item_id"]
            isOneToOne: false
            referencedRelation: "estimate_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_items_linked_category_item_id_fkey"
            columns: ["linked_category_item_id"]
            isOneToOne: false
            referencedRelation: "v_estimate_category_totals"
            referencedColumns: ["category_item_id"]
          },
          {
            foreignKeyName: "estimate_items_linked_sheet_id_fkey"
            columns: ["linked_sheet_id"]
            isOneToOne: false
            referencedRelation: "estimate_sheets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_items_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "estimate_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_items_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "v_estimate_category_totals"
            referencedColumns: ["category_item_id"]
          },
          {
            foreignKeyName: "estimate_items_sheet_id_fkey"
            columns: ["sheet_id"]
            isOneToOne: false
            referencedRelation: "estimate_sheets"
            referencedColumns: ["id"]
          },
        ]
      }
      estimate_sheets: {
        Row: {
          created_at: string
          estimate_id: number
          id: string
          sort_order: number
          title: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          estimate_id: number
          id?: string
          sort_order?: number
          title?: string | null
        }
        Update: {
          created_at?: string
          estimate_id?: number
          id?: string
          sort_order?: number
          title?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "estimate_sheets_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "estimates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_sheets_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "v_estimate_category_totals"
            referencedColumns: ["estimate_id"]
          },
        ]
      }
      estimates: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          approver_staff_id: number | null
          created_at: string
          created_by: number | null
          customer_honorific: string | null
          customer_id: number
          deleted_at: string | null
          estimate_number: string
          fixed_fee_config: Json | null
          id: number
          issue_date: string
          lost_reason: string | null
          net_amount: number | null
          net_calc_type: string | null
          net_perc: number | null
          notes: string | null
          payment_terms: string
          project_id: number | null
          returned_reason: string | null
          show_approver: boolean
          show_fixed_fees: boolean
          show_net: boolean
          show_reform_logo: boolean
          show_subtotals: boolean
          site_location: string | null
          staff_id: number | null
          stamp_header: string
          status: string
          tax_rate: number
          title: string
          total_with_tax: number | null
          updated_at: string
          valid_until: string | null
          work_period: string | null
        }
        ComputedFields: never
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          approver_staff_id?: number | null
          created_at?: string
          created_by?: number | null
          customer_honorific?: string | null
          customer_id: number
          deleted_at?: string | null
          estimate_number: string
          fixed_fee_config?: Json | null
          id?: number
          issue_date?: string
          lost_reason?: string | null
          net_amount?: number | null
          net_calc_type?: string | null
          net_perc?: number | null
          notes?: string | null
          payment_terms?: string
          project_id?: number | null
          returned_reason?: string | null
          show_approver?: boolean
          show_fixed_fees?: boolean
          show_net?: boolean
          show_reform_logo?: boolean
          show_subtotals?: boolean
          site_location?: string | null
          staff_id?: number | null
          stamp_header?: string
          status?: string
          tax_rate?: number
          title: string
          total_with_tax?: number | null
          updated_at?: string
          valid_until?: string | null
          work_period?: string | null
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          approver_staff_id?: number | null
          created_at?: string
          created_by?: number | null
          customer_honorific?: string | null
          customer_id?: number
          deleted_at?: string | null
          estimate_number?: string
          fixed_fee_config?: Json | null
          id?: number
          issue_date?: string
          lost_reason?: string | null
          net_amount?: number | null
          net_calc_type?: string | null
          net_perc?: number | null
          notes?: string | null
          payment_terms?: string
          project_id?: number | null
          returned_reason?: string | null
          show_approver?: boolean
          show_fixed_fees?: boolean
          show_net?: boolean
          show_reform_logo?: boolean
          show_subtotals?: boolean
          site_location?: string | null
          staff_id?: number | null
          stamp_header?: string
          status?: string
          tax_rate?: number
          title?: string
          total_with_tax?: number | null
          updated_at?: string
          valid_until?: string | null
          work_period?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "estimates_approver_staff_id_fkey"
            columns: ["approver_staff_id"]
            isOneToOne: false
            referencedRelation: "office_staff"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimates_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimates_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimates_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "Customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimates_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimates_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimates_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "office_staff"
            referencedColumns: ["id"]
          },
        ]
      }
      InventoryItems: {
        Row: {
          appsheet_id: string | null
          category: string | null
          created_at: string | null
          detail: string | null
          id: number
          image_url_1: string | null
          image_url_2: string | null
          image_url_3: string | null
          name: string
          quantity: number
          recorded_by: string | null
          recorded_date: string | null
          shelf_code: string | null
          slot_number: number | null
          updated_at: string | null
          warehouse_id: number | null
          worker_id: number | null
        }
        ComputedFields: never
        Insert: {
          appsheet_id?: string | null
          category?: string | null
          created_at?: string | null
          detail?: string | null
          id?: never
          image_url_1?: string | null
          image_url_2?: string | null
          image_url_3?: string | null
          name: string
          quantity?: number
          recorded_by?: string | null
          recorded_date?: string | null
          shelf_code?: string | null
          slot_number?: number | null
          updated_at?: string | null
          warehouse_id?: number | null
          worker_id?: number | null
        }
        Update: {
          appsheet_id?: string | null
          category?: string | null
          created_at?: string | null
          detail?: string | null
          id?: never
          image_url_1?: string | null
          image_url_2?: string | null
          image_url_3?: string | null
          name?: string
          quantity?: number
          recorded_by?: string | null
          recorded_date?: string | null
          shelf_code?: string | null
          slot_number?: number | null
          updated_at?: string | null
          warehouse_id?: number | null
          worker_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "InventoryItems_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "Warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "InventoryItems_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "InventoryItems_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      lineworks_dispatch_token: {
        Row: {
          id: number
          token: string
        }
        ComputedFields: never
        Insert: {
          id?: number
          token?: string
        }
        Update: {
          id?: number
          token?: string
        }
        Relationships: []
      }
      notification_outbox: {
        Row: {
          attempts: number
          created_at: string
          id: number
          kind: string
          last_attempt_at: string | null
          last_error: string | null
          message: string
          recipient_id: number
          recipient_type: string
          sent_at: string | null
          source_id: number
          source_table: string
          status: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          created_at?: string
          id?: never
          kind: string
          last_attempt_at?: string | null
          last_error?: string | null
          message: string
          recipient_id: number
          recipient_type: string
          sent_at?: string | null
          source_id: number
          source_table: string
          status?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          id?: never
          kind?: string
          last_attempt_at?: string | null
          last_error?: string | null
          message?: string
          recipient_id?: number
          recipient_type?: string
          sent_at?: string | null
          source_id?: number
          source_table?: string
          status?: string
        }
        Relationships: []
      }
      office_staff: {
        Row: {
          auth_user_id: string | null
          created_at: string | null
          id: number
          is_approver: boolean
          lineworks_user_id: string | null
          name: string
          role: string | null
          worker_id: number | null
        }
        ComputedFields: never
        Insert: {
          auth_user_id?: string | null
          created_at?: string | null
          id?: number
          is_approver?: boolean
          lineworks_user_id?: string | null
          name: string
          role?: string | null
          worker_id?: number | null
        }
        Update: {
          auth_user_id?: string | null
          created_at?: string | null
          id?: number
          is_approver?: boolean
          lineworks_user_id?: string | null
          name?: string
          role?: string | null
          worker_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "office_staff_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "office_staff_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_change_logs: {
        Row: {
          action: string
          after: Json | null
          before: Json | null
          changed_at: string
          changed_by: string | null
          id: number
          target_id: number
          target_type: string
        }
        ComputedFields: never
        Insert: {
          action: string
          after?: Json | null
          before?: Json | null
          changed_at?: string
          changed_by?: string | null
          id?: never
          target_id: number
          target_type: string
        }
        Update: {
          action?: string
          after?: Json | null
          before?: Json | null
          changed_at?: string
          changed_by?: string | null
          id?: never
          target_id?: number
          target_type?: string
        }
        Relationships: []
      }
      OvertimeApprovals: {
        Row: {
          acknowledged_at: string | null
          approved_at: string | null
          approved_by: string | null
          approved_hours: number | null
          created_at: string | null
          date: string
          id: number
          project_id: number
          reason: string | null
          requested_early_hours: number
          requested_hours: number
          status: string
          updated_at: string | null
          worker_name: string
        }
        ComputedFields: never
        Insert: {
          acknowledged_at?: string | null
          approved_at?: string | null
          approved_by?: string | null
          approved_hours?: number | null
          created_at?: string | null
          date: string
          id?: never
          project_id: number
          reason?: string | null
          requested_early_hours?: number
          requested_hours?: number
          status?: string
          updated_at?: string | null
          worker_name: string
        }
        Update: {
          acknowledged_at?: string | null
          approved_at?: string | null
          approved_by?: string | null
          approved_hours?: number | null
          created_at?: string | null
          date?: string
          id?: never
          project_id?: number
          reason?: string | null
          requested_early_hours?: number
          requested_hours?: number
          status?: string
          updated_at?: string | null
          worker_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "OvertimeApprovals_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "OvertimeApprovals_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      paid_leave_adjustments: {
        Row: {
          created_at: string
          created_by: string | null
          delta_days: number
          grant_id: number
          id: number
          reason: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          delta_days: number
          grant_id: number
          id?: never
          reason: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          delta_days?: number
          grant_id?: number
          id?: never
          reason?: string
        }
        Relationships: [
          {
            foreignKeyName: "paid_leave_adjustments_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "paid_leave_grants"
            referencedColumns: ["id"]
          },
        ]
      }
      paid_leave_events: {
        Row: {
          decided_by_worker_id: number | null
          id: number
          kind: string
          occurred_at: string
          request_id: number
        }
        ComputedFields: never
        Insert: {
          decided_by_worker_id?: number | null
          id?: never
          kind: string
          occurred_at?: string
          request_id: number
        }
        Update: {
          decided_by_worker_id?: number | null
          id?: never
          kind?: string
          occurred_at?: string
          request_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "paid_leave_events_decided_by_worker_id_fkey"
            columns: ["decided_by_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paid_leave_events_decided_by_worker_id_fkey"
            columns: ["decided_by_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paid_leave_events_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "paid_leave_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      paid_leave_grants: {
        Row: {
          basis: Json | null
          created_at: string
          created_by: string | null
          days: number
          expires_on: string
          grant_date: string
          id: number
          note: string | null
          pre_system_taken_days: number
          source: string
          status: string
          worker_id: number
        }
        ComputedFields: never
        Insert: {
          basis?: Json | null
          created_at?: string
          created_by?: string | null
          days: number
          expires_on: string
          grant_date: string
          id?: never
          note?: string | null
          pre_system_taken_days?: number
          source: string
          status: string
          worker_id: number
        }
        Update: {
          basis?: Json | null
          created_at?: string
          created_by?: string | null
          days?: number
          expires_on?: string
          grant_date?: string
          id?: never
          note?: string | null
          pre_system_taken_days?: number
          source?: string
          status?: string
          worker_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "paid_leave_grants_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paid_leave_grants_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      paid_leave_request_steps: {
        Row: {
          approver_worker_id: number | null
          comment: string | null
          decided_at: string | null
          decided_by: string | null
          decided_by_worker_id: number | null
          decision: string | null
          request_id: number
          step: number
        }
        ComputedFields: never
        Insert: {
          approver_worker_id?: number | null
          comment?: string | null
          decided_at?: string | null
          decided_by?: string | null
          decided_by_worker_id?: number | null
          decision?: string | null
          request_id: number
          step: number
        }
        Update: {
          approver_worker_id?: number | null
          comment?: string | null
          decided_at?: string | null
          decided_by?: string | null
          decided_by_worker_id?: number | null
          decision?: string | null
          request_id?: number
          step?: number
        }
        Relationships: [
          {
            foreignKeyName: "paid_leave_request_steps_approver_worker_id_fkey"
            columns: ["approver_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paid_leave_request_steps_approver_worker_id_fkey"
            columns: ["approver_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paid_leave_request_steps_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "paid_leave_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      paid_leave_requests: {
        Row: {
          assignment_id: number | null
          cancel_reason: string | null
          cancelled_by: string | null
          created_at: string
          current_step: number | null
          days: number
          decided_at: string | null
          ended_by_removal: boolean
          group_id: string | null
          id: number
          insufficient_balance: boolean
          leave_date: string
          part: string
          reason: string | null
          requested_by: string | null
          requested_by_name: string | null
          source: string
          status: string
          worker_id: number
        }
        ComputedFields: never
        Insert: {
          assignment_id?: number | null
          cancel_reason?: string | null
          cancelled_by?: string | null
          created_at?: string
          current_step?: number | null
          days: number
          decided_at?: string | null
          ended_by_removal?: boolean
          group_id?: string | null
          id?: never
          insufficient_balance?: boolean
          leave_date: string
          part: string
          reason?: string | null
          requested_by?: string | null
          requested_by_name?: string | null
          source: string
          status: string
          worker_id: number
        }
        Update: {
          assignment_id?: number | null
          cancel_reason?: string | null
          cancelled_by?: string | null
          created_at?: string
          current_step?: number | null
          days?: number
          decided_at?: string | null
          ended_by_removal?: boolean
          group_id?: string | null
          id?: never
          insufficient_balance?: boolean
          leave_date?: string
          part?: string
          reason?: string | null
          requested_by?: string | null
          requested_by_name?: string | null
          source?: string
          status?: string
          worker_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "paid_leave_requests_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paid_leave_requests_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      paid_leave_usages: {
        Row: {
          days: number
          grant_id: number
          request_id: number
        }
        ComputedFields: never
        Insert: {
          days: number
          grant_id: number
          request_id: number
        }
        Update: {
          days?: number
          grant_id?: number
          request_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "paid_leave_usages_grant_id_fkey"
            columns: ["grant_id"]
            isOneToOne: false
            referencedRelation: "paid_leave_grants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paid_leave_usages_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "paid_leave_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_abbreviations: {
        Row: {
          code: string
          created_at: string
          description: string | null
          id: number
          name: string | null
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          description?: string | null
          id?: number
          name?: string | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          code?: string
          created_at?: string
          description?: string | null
          id?: number
          name?: string | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      paint_classification_axes: {
        Row: {
          created_at: string
          id: number
          name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          name: string
        }
        Update: {
          created_at?: string
          id?: number
          name?: string
        }
        Relationships: []
      }
      paint_classification_tags: {
        Row: {
          axis_id: number
          created_at: string
          id: number
          sort_order: number | null
          value: string
        }
        ComputedFields: never
        Insert: {
          axis_id: number
          created_at?: string
          id?: number
          sort_order?: number | null
          value: string
        }
        Update: {
          axis_id?: number
          created_at?: string
          id?: number
          sort_order?: number | null
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "paint_classification_tags_axis_id_fkey"
            columns: ["axis_id"]
            isOneToOne: false
            referencedRelation: "paint_classification_axes"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_item_aliases: {
        Row: {
          color: string | null
          created_at: string
          excluded_reason: string | null
          gloss: string | null
          id: number
          item_key: string
          package_id: number | null
          sample_name: string
          skip_price: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          excluded_reason?: string | null
          gloss?: string | null
          id?: number
          item_key: string
          package_id?: number | null
          sample_name: string
          skip_price?: boolean
          updated_at?: string
        }
        Update: {
          color?: string | null
          created_at?: string
          excluded_reason?: string | null
          gloss?: string | null
          id?: number
          item_key?: string
          package_id?: number | null
          sample_name?: string
          skip_price?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "paint_item_aliases_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "paint_product_packages"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_manufacturers: {
        Row: {
          created_at: string
          id: number
          name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          name: string
        }
        Update: {
          created_at?: string
          id?: number
          name?: string
        }
        Relationships: []
      }
      paint_process_roles: {
        Row: {
          created_at: string
          id: number
          name: string
          sort_order: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          name: string
          sort_order?: number | null
        }
        Update: {
          created_at?: string
          id?: number
          name?: string
          sort_order?: number | null
        }
        Relationships: []
      }
      paint_product_packages: {
        Row: {
          created_at: string
          id: number
          kind: string
          product_id: number
          size_unit: string | null
          size_value: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          kind: string
          product_id: number
          size_unit?: string | null
          size_value?: number | null
        }
        Update: {
          created_at?: string
          id?: number
          kind?: string
          product_id?: number
          size_unit?: string | null
          size_value?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "paint_product_packages_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "paint_product_packages_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_product_standards: {
        Row: {
          created_at: string
          product_id: number
          standard_id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          product_id: number
          standard_id: number
        }
        Update: {
          created_at?: string
          product_id?: number
          standard_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "paint_product_standards_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "paint_product_standards_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paint_product_standards_standard_id_fkey"
            columns: ["standard_id"]
            isOneToOne: false
            referencedRelation: "paint_standards"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_product_tags: {
        Row: {
          created_at: string
          product_id: number
          tag_id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          product_id: number
          tag_id: number
        }
        Update: {
          created_at?: string
          product_id?: number
          tag_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "paint_product_tags_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "paint_product_tags_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paint_product_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "paint_classification_tags"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_product_usage_rates: {
        Row: {
          coats: string | null
          condition: string | null
          created_at: string
          id: number
          method: string | null
          note: string | null
          product_id: number
          rate_max: number | null
          rate_min: number
          sort_order: number
          source_date: string | null
          source_kind: string | null
          source_name: string | null
          source_url: string | null
          unit: string
        }
        ComputedFields: never
        Insert: {
          coats?: string | null
          condition?: string | null
          created_at?: string
          id?: number
          method?: string | null
          note?: string | null
          product_id: number
          rate_max?: number | null
          rate_min: number
          sort_order: number
          source_date?: string | null
          source_kind?: string | null
          source_name?: string | null
          source_url?: string | null
          unit: string
        }
        Update: {
          coats?: string | null
          condition?: string | null
          created_at?: string
          id?: number
          method?: string | null
          note?: string | null
          product_id?: number
          rate_max?: number | null
          rate_min?: number
          sort_order?: number
          source_date?: string | null
          source_kind?: string | null
          source_name?: string | null
          source_url?: string | null
          unit?: string
        }
        Relationships: [
          {
            foreignKeyName: "paint_product_usage_rates_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "paint_product_usage_rates_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_products: {
        Row: {
          created_at: string
          deleted_at: string | null
          dilution_rate: string | null
          drying_time: string | null
          formaldehyde_grade: string | null
          id: number
          manufacturer_id: number
          name: string
          note: string | null
          pot_life: string | null
          process_role_id: number
          product_code: string | null
          recoat_interval_max_days: number | null
          recoat_interval_standard_days: number | null
          reference_price: number | null
          reference_price_unit: string | null
          standard_usage_rate: number | null
          updated_at: string
          usage_rate_unit: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          deleted_at?: string | null
          dilution_rate?: string | null
          drying_time?: string | null
          formaldehyde_grade?: string | null
          id?: number
          manufacturer_id: number
          name: string
          note?: string | null
          pot_life?: string | null
          process_role_id: number
          product_code?: string | null
          recoat_interval_max_days?: number | null
          recoat_interval_standard_days?: number | null
          reference_price?: number | null
          reference_price_unit?: string | null
          standard_usage_rate?: number | null
          updated_at?: string
          usage_rate_unit?: string | null
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          dilution_rate?: string | null
          drying_time?: string | null
          formaldehyde_grade?: string | null
          id?: number
          manufacturer_id?: number
          name?: string
          note?: string | null
          pot_life?: string | null
          process_role_id?: number
          product_code?: string | null
          recoat_interval_max_days?: number | null
          recoat_interval_standard_days?: number | null
          reference_price?: number | null
          reference_price_unit?: string | null
          standard_usage_rate?: number | null
          updated_at?: string
          usage_rate_unit?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "paint_products_manufacturer_id_fkey"
            columns: ["manufacturer_id"]
            isOneToOne: false
            referencedRelation: "paint_manufacturers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paint_products_process_role_id_fkey"
            columns: ["process_role_id"]
            isOneToOne: false
            referencedRelation: "paint_process_roles"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_standards: {
        Row: {
          code: string
          created_at: string
          id: number
          is_abolished: boolean
          name: string | null
          sort_order: number
          standard_type: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          id?: number
          is_abolished?: boolean
          name?: string | null
          sort_order?: number
          standard_type: string
          updated_at?: string
        }
        Update: {
          code?: string
          created_at?: string
          id?: number
          is_abolished?: boolean
          name?: string | null
          sort_order?: number
          standard_type?: string
          updated_at?: string
        }
        Relationships: []
      }
      password_change_log_reads: {
        Row: {
          auth_user_id: string
          last_read_at: string
        }
        ComputedFields: never
        Insert: {
          auth_user_id: string
          last_read_at?: string
        }
        Update: {
          auth_user_id?: string
          last_read_at?: string
        }
        Relationships: []
      }
      password_change_log_state: {
        Row: {
          auth_user_id: string
          password_fingerprint: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          auth_user_id: string
          password_fingerprint: string
          updated_at?: string
        }
        Update: {
          auth_user_id?: string
          password_fingerprint?: string
          updated_at?: string
        }
        Relationships: []
      }
      password_change_logs: {
        Row: {
          auth_user_id: string | null
          created_at: string
          email: string | null
          forwarded_for: string | null
          id: number
          ip_address: string | null
          kind: string
          login_id: string | null
          operator_staff_id: number | null
          operator_staff_name: string | null
          staff_id: number | null
          staff_name: string | null
          user_agent: string | null
          worker_id: number | null
        }
        ComputedFields: never
        Insert: {
          auth_user_id?: string | null
          created_at?: string
          email?: string | null
          forwarded_for?: string | null
          id?: number
          ip_address?: string | null
          kind?: string
          login_id?: string | null
          operator_staff_id?: number | null
          operator_staff_name?: string | null
          staff_id?: number | null
          staff_name?: string | null
          user_agent?: string | null
          worker_id?: number | null
        }
        Update: {
          auth_user_id?: string | null
          created_at?: string
          email?: string | null
          forwarded_for?: string | null
          id?: number
          ip_address?: string | null
          kind?: string
          login_id?: string | null
          operator_staff_id?: number | null
          operator_staff_name?: string | null
          staff_id?: number | null
          staff_name?: string | null
          user_agent?: string | null
          worker_id?: number | null
        }
        Relationships: []
      }
      Projects: {
        Row: {
          actual_departure_time: string | null
          assignment_target_ninku: number | null
          bar_color: string | null
          contract_amount: number | null
          contractPdfUrl: string | null
          created_at: string
          customerId: number | null
          display_order: number | null
          endDate: string | null
          estimatedAmount: number | null
          estimatePdfUrl: string | null
          finalAmount: number | null
          foreman_worker_id: number | null
          id: number
          is_prime_contractor: boolean | null
          isPaid: boolean | null
          name: string | null
          order: number
          project_code: string | null
          short_name: string | null
          show_on_home: boolean | null
          site_address: string | null
          site_distance_km: number | null
          site_manager_1_worker_id: number | null
          site_manager_2_worker_id: number | null
          site_manager_3_worker_id: number | null
          site_manager_4_worker_id: number | null
          startDate: string | null
          status: string | null
          taxAmount: number | null
          travel_minutes: number | null
          work_start_allowed_time: string | null
        }
        ComputedFields: never
        Insert: {
          actual_departure_time?: string | null
          assignment_target_ninku?: number | null
          bar_color?: string | null
          contract_amount?: number | null
          contractPdfUrl?: string | null
          created_at?: string
          customerId?: number | null
          display_order?: number | null
          endDate?: string | null
          estimatedAmount?: number | null
          estimatePdfUrl?: string | null
          finalAmount?: number | null
          foreman_worker_id?: number | null
          id?: number
          is_prime_contractor?: boolean | null
          isPaid?: boolean | null
          name?: string | null
          order: number
          project_code?: string | null
          short_name?: string | null
          show_on_home?: boolean | null
          site_address?: string | null
          site_distance_km?: number | null
          site_manager_1_worker_id?: number | null
          site_manager_2_worker_id?: number | null
          site_manager_3_worker_id?: number | null
          site_manager_4_worker_id?: number | null
          startDate?: string | null
          status?: string | null
          taxAmount?: number | null
          travel_minutes?: number | null
          work_start_allowed_time?: string | null
        }
        Update: {
          actual_departure_time?: string | null
          assignment_target_ninku?: number | null
          bar_color?: string | null
          contract_amount?: number | null
          contractPdfUrl?: string | null
          created_at?: string
          customerId?: number | null
          display_order?: number | null
          endDate?: string | null
          estimatedAmount?: number | null
          estimatePdfUrl?: string | null
          finalAmount?: number | null
          foreman_worker_id?: number | null
          id?: number
          is_prime_contractor?: boolean | null
          isPaid?: boolean | null
          name?: string | null
          order?: number
          project_code?: string | null
          short_name?: string | null
          show_on_home?: boolean | null
          site_address?: string | null
          site_distance_km?: number | null
          site_manager_1_worker_id?: number | null
          site_manager_2_worker_id?: number | null
          site_manager_3_worker_id?: number | null
          site_manager_4_worker_id?: number | null
          startDate?: string | null
          status?: string | null
          taxAmount?: number | null
          travel_minutes?: number | null
          work_start_allowed_time?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "Projects_customerId_fkey"
            columns: ["customerId"]
            isOneToOne: false
            referencedRelation: "Customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_foreman_worker_id_fkey"
            columns: ["foreman_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_foreman_worker_id_fkey"
            columns: ["foreman_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_1_worker_id_fkey"
            columns: ["site_manager_1_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_1_worker_id_fkey"
            columns: ["site_manager_1_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_2_worker_id_fkey"
            columns: ["site_manager_2_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_2_worker_id_fkey"
            columns: ["site_manager_2_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_3_worker_id_fkey"
            columns: ["site_manager_3_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_3_worker_id_fkey"
            columns: ["site_manager_3_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_4_worker_id_fkey"
            columns: ["site_manager_4_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_4_worker_id_fkey"
            columns: ["site_manager_4_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      ProjectSuspensions: {
        Row: {
          created_at: string | null
          end_date: string
          id: number
          project_id: number
          reason: string | null
          start_date: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          end_date: string
          id?: number
          project_id: number
          reason?: string | null
          start_date: string
        }
        Update: {
          created_at?: string | null
          end_date?: string
          id?: number
          project_id?: number
          reason?: string | null
          start_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "ProjectSuspensions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ProjectSuspensions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      ProjectTasks: {
        Row: {
          created_at: string
          endDate: string | null
          estimated_amount: number
          id: number
          name: string | null
          order: number | null
          progress_percentage: number | null
          projectId: number | null
          serviceMasterId: number | null
          startDate: string | null
          status: string | null
          target_hours: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          endDate?: string | null
          estimated_amount?: number
          id?: number
          name?: string | null
          order?: number | null
          progress_percentage?: number | null
          projectId?: number | null
          serviceMasterId?: number | null
          startDate?: string | null
          status?: string | null
          target_hours?: number | null
        }
        Update: {
          created_at?: string
          endDate?: string | null
          estimated_amount?: number
          id?: number
          name?: string | null
          order?: number | null
          progress_percentage?: number | null
          projectId?: number | null
          serviceMasterId?: number | null
          startDate?: string | null
          status?: string | null
          target_hours?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "ProjectTasks_projectId_fkey"
            columns: ["projectId"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ProjectTasks_projectId_fkey"
            columns: ["projectId"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      PurchaseRecords: {
        Row: {
          amount: number | null
          created_at: string
          date: string | null
          id: number
          item_name: string | null
          note: string | null
          paint_product_id: number | null
          project_id: number | null
          project_name: string | null
          quantity: number | null
          supplier: string | null
          unit: string | null
          unit_price: number | null
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          created_at?: string
          date?: string | null
          id?: number
          item_name?: string | null
          note?: string | null
          paint_product_id?: number | null
          project_id?: number | null
          project_name?: string | null
          quantity?: number | null
          supplier?: string | null
          unit?: string | null
          unit_price?: number | null
        }
        Update: {
          amount?: number | null
          created_at?: string
          date?: string | null
          id?: number
          item_name?: string | null
          note?: string | null
          paint_product_id?: number | null
          project_id?: number | null
          project_name?: string | null
          quantity?: number | null
          supplier?: string | null
          unit?: string | null
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "PurchaseRecords_paint_product_id_fkey"
            columns: ["paint_product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "PurchaseRecords_paint_product_id_fkey"
            columns: ["paint_product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "PurchaseRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "PurchaseRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_share: {
        Row: {
          id: number
          token: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          id?: number
          token?: string | null
          updated_at?: string
        }
        Update: {
          id?: number
          token?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      SubcontractContracts: {
        Row: {
          contract_amount: number | null
          created_at: string
          end_date: string | null
          id: string
          needs_review: boolean
          project_id: number
          scope: string | null
          start_date: string | null
          subcontractor_id: number
          type: string
          unit_price: number | null
        }
        ComputedFields: never
        Insert: {
          contract_amount?: number | null
          created_at?: string
          end_date?: string | null
          id?: string
          needs_review?: boolean
          project_id: number
          scope?: string | null
          start_date?: string | null
          subcontractor_id: number
          type: string
          unit_price?: number | null
        }
        Update: {
          contract_amount?: number | null
          created_at?: string
          end_date?: string | null
          id?: string
          needs_review?: boolean
          project_id?: number
          scope?: string | null
          start_date?: string | null
          subcontractor_id?: number
          type?: string
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "SubcontractContracts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SubcontractContracts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SubcontractContracts_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: false
            referencedRelation: "Subcontractors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SubcontractContracts_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: false
            referencedRelation: "subcontractors_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      SubcontractorRecords: {
        Row: {
          company_name: string
          created_at: string
          date: string
          id: string
          project_id: number
          subcontractor_id: number | null
          unit_price: number
          worker_count: number
          worker_name: string | null
        }
        ComputedFields: never
        Insert: {
          company_name: string
          created_at?: string
          date: string
          id?: string
          project_id: number
          subcontractor_id?: number | null
          unit_price?: number
          worker_count: number
          worker_name?: string | null
        }
        Update: {
          company_name?: string
          created_at?: string
          date?: string
          id?: string
          project_id?: number
          subcontractor_id?: number | null
          unit_price?: number
          worker_count?: number
          worker_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "subcontractor_records_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: false
            referencedRelation: "Subcontractors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subcontractor_records_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: false
            referencedRelation: "subcontractors_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SubcontractorRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SubcontractorRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      Subcontractors: {
        Row: {
          active: boolean
          created_at: string
          id: number
          name: string
          show_in_assignment: boolean
          standard_unit_price: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: number
          name: string
          show_in_assignment?: boolean
          standard_unit_price?: number
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: number
          name?: string
          show_in_assignment?: boolean
          standard_unit_price?: number
        }
        Relationships: []
      }
      SupplierLedgerEntries: {
        Row: {
          amount_excl_tax: number | null
          amount_incl_tax: number | null
          cost_element: string | null
          created_at: string
          entry_date: string
          entry_type: string
          id: number
          item_name: string | null
          note: string | null
          paint_product_id: number | null
          payment_amount: number | null
          project_code: string | null
          project_id: number | null
          project_name: string | null
          quantity: number | null
          sort_order: number
          source_balance: number | null
          source_file: string | null
          source_row: number | null
          spec: string | null
          supplier_code: string | null
          supplier_name: string
          tax_amount: number | null
          unit: string | null
          unit_price: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_excl_tax?: number | null
          amount_incl_tax?: number | null
          cost_element?: string | null
          created_at?: string
          entry_date: string
          entry_type?: string
          id?: number
          item_name?: string | null
          note?: string | null
          paint_product_id?: number | null
          payment_amount?: number | null
          project_code?: string | null
          project_id?: number | null
          project_name?: string | null
          quantity?: number | null
          sort_order?: number
          source_balance?: number | null
          source_file?: string | null
          source_row?: number | null
          spec?: string | null
          supplier_code?: string | null
          supplier_name: string
          tax_amount?: number | null
          unit?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          amount_excl_tax?: number | null
          amount_incl_tax?: number | null
          cost_element?: string | null
          created_at?: string
          entry_date?: string
          entry_type?: string
          id?: number
          item_name?: string | null
          note?: string | null
          paint_product_id?: number | null
          payment_amount?: number | null
          project_code?: string | null
          project_id?: number | null
          project_name?: string | null
          quantity?: number | null
          sort_order?: number
          source_balance?: number | null
          source_file?: string | null
          source_row?: number | null
          spec?: string | null
          supplier_code?: string | null
          supplier_name?: string
          tax_amount?: number | null
          unit?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "SupplierLedgerEntries_paint_product_id_fkey"
            columns: ["paint_product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "SupplierLedgerEntries_paint_product_id_fkey"
            columns: ["paint_product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SupplierLedgerEntries_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SupplierLedgerEntries_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      system_settings: {
        Row: {
          company_address: string | null
          company_fax: string | null
          company_name: string | null
          company_tel: string | null
          company_zip: string | null
          early_rule_start_date: string | null
          est_default_show_approver: boolean
          est_default_show_fixed_fees: boolean
          est_default_show_net: boolean
          est_default_show_subtotals: boolean
          est_default_stamp_header: string
          est_default_valid_days: number
          est_fixed_fee_defaults: Json | null
          hourly_wage: number
          id: number
          lineworks_admin_app_url: string | null
          lineworks_enabled: boolean
          lineworks_notify_approval_pending: boolean
          lineworks_notify_approval_result: boolean
          lineworks_notify_cert_expiry: boolean
          lineworks_notify_estimate_request: boolean
          lineworks_notify_estimate_result: boolean
          lineworks_worker_app_url: string | null
          paid_leave_obligation_alert_months: number
          paid_leave_requests_start_on: string | null
          stamp_approver_url: string | null
          stamp_company_url: string | null
          stamp_representative_url: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_address?: string | null
          company_fax?: string | null
          company_name?: string | null
          company_tel?: string | null
          company_zip?: string | null
          early_rule_start_date?: string | null
          est_default_show_approver?: boolean
          est_default_show_fixed_fees?: boolean
          est_default_show_net?: boolean
          est_default_show_subtotals?: boolean
          est_default_stamp_header?: string
          est_default_valid_days?: number
          est_fixed_fee_defaults?: Json | null
          hourly_wage?: number
          id?: number
          lineworks_admin_app_url?: string | null
          lineworks_enabled?: boolean
          lineworks_notify_approval_pending?: boolean
          lineworks_notify_approval_result?: boolean
          lineworks_notify_cert_expiry?: boolean
          lineworks_notify_estimate_request?: boolean
          lineworks_notify_estimate_result?: boolean
          lineworks_worker_app_url?: string | null
          paid_leave_obligation_alert_months?: number
          paid_leave_requests_start_on?: string | null
          stamp_approver_url?: string | null
          stamp_company_url?: string | null
          stamp_representative_url?: string | null
          updated_at?: string
        }
        Update: {
          company_address?: string | null
          company_fax?: string | null
          company_name?: string | null
          company_tel?: string | null
          company_zip?: string | null
          early_rule_start_date?: string | null
          est_default_show_approver?: boolean
          est_default_show_fixed_fees?: boolean
          est_default_show_net?: boolean
          est_default_show_subtotals?: boolean
          est_default_stamp_header?: string
          est_default_valid_days?: number
          est_fixed_fee_defaults?: Json | null
          hourly_wage?: number
          id?: number
          lineworks_admin_app_url?: string | null
          lineworks_enabled?: boolean
          lineworks_notify_approval_pending?: boolean
          lineworks_notify_approval_result?: boolean
          lineworks_notify_cert_expiry?: boolean
          lineworks_notify_estimate_request?: boolean
          lineworks_notify_estimate_result?: boolean
          lineworks_worker_app_url?: string | null
          paid_leave_obligation_alert_months?: number
          paid_leave_requests_start_on?: string | null
          stamp_approver_url?: string | null
          stamp_company_url?: string | null
          stamp_representative_url?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      TaskRecords: {
        Row: {
          created_at: string
          date: string
          early_overtime_hours: number
          early_unapproved_hours: number
          end_time: string | null
          hours: number
          id: number
          note: string | null
          overtime_hours: number
          project_id: number
          project_task_id: number
          start_time: string | null
          updated_at: string
          work_allowance: boolean | null
          worker_name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          date: string
          early_overtime_hours?: number
          early_unapproved_hours?: number
          end_time?: string | null
          hours?: number
          id?: number
          note?: string | null
          overtime_hours?: number
          project_id: number
          project_task_id: number
          start_time?: string | null
          updated_at?: string
          work_allowance?: boolean | null
          worker_name: string
        }
        Update: {
          created_at?: string
          date?: string
          early_overtime_hours?: number
          early_unapproved_hours?: number
          end_time?: string | null
          hours?: number
          id?: number
          note?: string | null
          overtime_hours?: number
          project_id?: number
          project_task_id?: number
          start_time?: string | null
          updated_at?: string
          work_allowance?: boolean | null
          worker_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "TaskRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "TaskRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "TaskRecords_project_task_id_fkey"
            columns: ["project_task_id"]
            isOneToOne: false
            referencedRelation: "project_tasks_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "TaskRecords_project_task_id_fkey"
            columns: ["project_task_id"]
            isOneToOne: false
            referencedRelation: "ProjectTasks"
            referencedColumns: ["id"]
          },
        ]
      }
      Warehouses: {
        Row: {
          created_at: string | null
          display_order: number | null
          id: number
          map_image_url: string | null
          name: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          display_order?: number | null
          id?: never
          map_image_url?: string | null
          name: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          display_order?: number | null
          id?: never
          map_image_url?: string | null
          name?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      WorkAllowanceApprovals: {
        Row: {
          acknowledged_at: string | null
          approved_at: string | null
          approved_by: string | null
          approved_task_names: string[] | null
          created_at: string | null
          date: string
          id: number
          project_id: number
          status: string
          task_names: string[]
          updated_at: string | null
          worker_name: string
        }
        ComputedFields: never
        Insert: {
          acknowledged_at?: string | null
          approved_at?: string | null
          approved_by?: string | null
          approved_task_names?: string[] | null
          created_at?: string | null
          date: string
          id?: never
          project_id: number
          status?: string
          task_names?: string[]
          updated_at?: string | null
          worker_name: string
        }
        Update: {
          acknowledged_at?: string | null
          approved_at?: string | null
          approved_by?: string | null
          approved_task_names?: string[] | null
          created_at?: string | null
          date?: string
          id?: never
          project_id?: number
          status?: string
          task_names?: string[]
          updated_at?: string | null
          worker_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "WorkAllowanceApprovals_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "WorkAllowanceApprovals_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      WorkerCertifications: {
        Row: {
          acquisitionDate: string | null
          created_at: string
          expiryDate: string | null
          id: number
          name: string | null
          registrationNumber: string | null
          workerId: number | null
        }
        ComputedFields: never
        Insert: {
          acquisitionDate?: string | null
          created_at?: string
          expiryDate?: string | null
          id?: number
          name?: string | null
          registrationNumber?: string | null
          workerId?: number | null
        }
        Update: {
          acquisitionDate?: string | null
          created_at?: string
          expiryDate?: string | null
          id?: number
          name?: string | null
          registrationNumber?: string | null
          workerId?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "WorkerCertifications_workerId_fkey"
            columns: ["workerId"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "WorkerCertifications_workerId_fkey"
            columns: ["workerId"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      WorkerDailyBreakSettings: {
        Row: {
          break_durations: NonNullable<Json>
          date: string
          updated_at: string
          worker_name: string
        }
        ComputedFields: never
        Insert: {
          break_durations?: NonNullable<Json>
          date: string
          updated_at?: string
          worker_name: string
        }
        Update: {
          break_durations?: NonNullable<Json>
          date?: string
          updated_at?: string
          worker_name?: string
        }
        Relationships: []
      }
      WorkerDailyDepartures: {
        Row: {
          date: string
          departure_time: string
          early_ok_hours: number
          early_unapproved_hours: number
          project_id: number
          travel_hours: number
          updated_at: string
          worker_name: string
        }
        ComputedFields: never
        Insert: {
          date: string
          departure_time: string
          early_ok_hours?: number
          early_unapproved_hours?: number
          project_id: number
          travel_hours?: number
          updated_at?: string
          worker_name: string
        }
        Update: {
          date?: string
          departure_time?: string
          early_ok_hours?: number
          early_unapproved_hours?: number
          project_id?: number
          travel_hours?: number
          updated_at?: string
          worker_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "WorkerDailyDepartures_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "WorkerDailyDepartures_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      Workers: {
        Row: {
          address: string | null
          auth_user_id: string | null
          birthDate: string | null
          contactInfo: string | null
          cpdsNumber: string | null
          created_at: string
          department_id: number | null
          display_order: number | null
          employment_type: string | null
          exclude_from_daily_report: boolean
          hireDate: string | null
          id: number
          kana: string | null
          lineworks_user_id: string | null
          name: string | null
          on_leave_of_absence: boolean
          order: number | null
          paid_leave_eligible: boolean
          resignation_date: string | null
          show_in_assignment: boolean
          stamp_url: string | null
          subcontractor_id: number | null
          weekly_work_days: number | null
          weekly_work_hours: number | null
          worker_type: string
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          auth_user_id?: string | null
          birthDate?: string | null
          contactInfo?: string | null
          cpdsNumber?: string | null
          created_at?: string
          department_id?: number | null
          display_order?: number | null
          employment_type?: string | null
          exclude_from_daily_report?: boolean
          hireDate?: string | null
          id?: number
          kana?: string | null
          lineworks_user_id?: string | null
          name?: string | null
          on_leave_of_absence?: boolean
          order?: number | null
          paid_leave_eligible?: boolean
          resignation_date?: string | null
          show_in_assignment?: boolean
          stamp_url?: string | null
          subcontractor_id?: number | null
          weekly_work_days?: number | null
          weekly_work_hours?: number | null
          worker_type?: string
        }
        Update: {
          address?: string | null
          auth_user_id?: string | null
          birthDate?: string | null
          contactInfo?: string | null
          cpdsNumber?: string | null
          created_at?: string
          department_id?: number | null
          display_order?: number | null
          employment_type?: string | null
          exclude_from_daily_report?: boolean
          hireDate?: string | null
          id?: number
          kana?: string | null
          lineworks_user_id?: string | null
          name?: string | null
          on_leave_of_absence?: boolean
          order?: number | null
          paid_leave_eligible?: boolean
          resignation_date?: string | null
          show_in_assignment?: boolean
          stamp_url?: string | null
          subcontractor_id?: number | null
          weekly_work_days?: number | null
          weekly_work_hours?: number | null
          worker_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "Workers_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workers_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: true
            referencedRelation: "Subcontractors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workers_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: true
            referencedRelation: "subcontractors_directory"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      paint_item_summaries: {
        Row: {
          color: string | null
          excluded_reason: string | null
          gloss: string | null
          is_material: boolean | null
          item_key: string | null
          kind: string | null
          last_date: string | null
          last_unit: string | null
          last_unit_price: number | null
          line_count: number | null
          product_id: number | null
          product_name: string | null
          sample_name: string | null
          size_unit: string | null
          size_value: number | null
          skip_price: boolean | null
          status: string | null
          supplier_names: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      paint_package_prices: {
        Row: {
          kind: string | null
          last_purchase_date: string | null
          latest_price: number | null
          latest_price_date: string | null
          line_count: number | null
          package_id: number | null
          product_id: number | null
          purchased_in_year: boolean | null
          size_unit: string | null
          size_value: number | null
          year_max_price: number | null
          year_min_price: number | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "paint_item_aliases_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "paint_product_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paint_product_packages_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "paint_product_packages_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
        ]
      }
      paint_purchase_lines: {
        Row: {
          amount_excl_tax: number | null
          color: string | null
          entry_date: string | null
          gloss: string | null
          id: number | null
          is_priced: boolean | null
          item_key: string | null
          item_name: string | null
          package_id: number | null
          product_id: number | null
          project_name: string | null
          quantity: number | null
          skip_price: boolean | null
          sort_order: number | null
          spec: string | null
          supplier_name: string | null
          unit: string | null
          unit_price: number | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "paint_item_aliases_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "paint_product_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paint_product_packages_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_item_summaries"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "paint_product_packages_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "paint_products"
            referencedColumns: ["id"]
          },
        ]
      }
      project_tasks_directory: {
        Row: {
          created_at: string | null
          endDate: string | null
          id: number | null
          name: string | null
          order: number | null
          progress_percentage: number | null
          projectId: number | null
          startDate: string | null
          status: string | null
          target_hours: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          endDate?: string | null
          id?: number | null
          name?: string | null
          order?: number | null
          progress_percentage?: number | null
          projectId?: number | null
          startDate?: string | null
          status?: string | null
          target_hours?: number | null
        }
        Update: {
          created_at?: string | null
          endDate?: string | null
          id?: number | null
          name?: string | null
          order?: number | null
          progress_percentage?: number | null
          projectId?: number | null
          startDate?: string | null
          status?: string | null
          target_hours?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "ProjectTasks_projectId_fkey"
            columns: ["projectId"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ProjectTasks_projectId_fkey"
            columns: ["projectId"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      projects_directory: {
        Row: {
          actual_departure_time: string | null
          assignment_target_ninku: number | null
          bar_color: string | null
          created_at: string | null
          display_order: number | null
          endDate: string | null
          foreman_worker_id: number | null
          id: number | null
          name: string | null
          order: number | null
          short_name: string | null
          show_on_home: boolean | null
          site_manager_1_worker_id: number | null
          site_manager_2_worker_id: number | null
          site_manager_3_worker_id: number | null
          site_manager_4_worker_id: number | null
          startDate: string | null
          status: string | null
          travel_minutes: number | null
          work_start_allowed_time: string | null
        }
        ComputedFields: never
        Insert: {
          actual_departure_time?: string | null
          assignment_target_ninku?: number | null
          bar_color?: string | null
          created_at?: string | null
          display_order?: number | null
          endDate?: string | null
          foreman_worker_id?: number | null
          id?: number | null
          name?: string | null
          order?: number | null
          short_name?: string | null
          show_on_home?: boolean | null
          site_manager_1_worker_id?: number | null
          site_manager_2_worker_id?: number | null
          site_manager_3_worker_id?: number | null
          site_manager_4_worker_id?: number | null
          startDate?: string | null
          status?: string | null
          travel_minutes?: number | null
          work_start_allowed_time?: string | null
        }
        Update: {
          actual_departure_time?: string | null
          assignment_target_ninku?: number | null
          bar_color?: string | null
          created_at?: string | null
          display_order?: number | null
          endDate?: string | null
          foreman_worker_id?: number | null
          id?: number | null
          name?: string | null
          order?: number | null
          short_name?: string | null
          show_on_home?: boolean | null
          site_manager_1_worker_id?: number | null
          site_manager_2_worker_id?: number | null
          site_manager_3_worker_id?: number | null
          site_manager_4_worker_id?: number | null
          startDate?: string | null
          status?: string | null
          travel_minutes?: number | null
          work_start_allowed_time?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "Projects_foreman_worker_id_fkey"
            columns: ["foreman_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_foreman_worker_id_fkey"
            columns: ["foreman_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_1_worker_id_fkey"
            columns: ["site_manager_1_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_1_worker_id_fkey"
            columns: ["site_manager_1_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_2_worker_id_fkey"
            columns: ["site_manager_2_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_2_worker_id_fkey"
            columns: ["site_manager_2_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_3_worker_id_fkey"
            columns: ["site_manager_3_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_3_worker_id_fkey"
            columns: ["site_manager_3_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_4_worker_id_fkey"
            columns: ["site_manager_4_worker_id"]
            isOneToOne: false
            referencedRelation: "Workers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "Projects_site_manager_4_worker_id_fkey"
            columns: ["site_manager_4_worker_id"]
            isOneToOne: false
            referencedRelation: "workers_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      subcontractor_records_directory: {
        Row: {
          company_name: string | null
          date: string | null
          id: string | null
          project_id: number | null
          subcontractor_id: number | null
          worker_count: number | null
          worker_name: string | null
        }
        ComputedFields: never
        Insert: {
          company_name?: string | null
          date?: string | null
          id?: string | null
          project_id?: number | null
          subcontractor_id?: number | null
          worker_count?: number | null
          worker_name?: string | null
        }
        Update: {
          company_name?: string | null
          date?: string | null
          id?: string | null
          project_id?: number | null
          subcontractor_id?: number | null
          worker_count?: number | null
          worker_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "subcontractor_records_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: false
            referencedRelation: "Subcontractors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subcontractor_records_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: false
            referencedRelation: "subcontractors_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SubcontractorRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "Projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "SubcontractorRecords_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects_directory"
            referencedColumns: ["id"]
          },
        ]
      }
      subcontractors_directory: {
        Row: {
          active: boolean | null
          id: number | null
          name: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean | null
          id?: number | null
          name?: string | null
        }
        Update: {
          active?: boolean | null
          id?: number | null
          name?: string | null
        }
        Relationships: []
      }
      v_estimate_category_totals: {
        Row: {
          category_amount: number | null
          category_item_id: number | null
          category_name: string | null
          category_symbol: string | null
          estimate_id: number | null
          estimate_number: string | null
          estimate_title: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      workers_directory: {
        Row: {
          display_order: number | null
          id: number | null
          name: string | null
          resignation_date: string | null
          show_in_assignment: boolean | null
          subcontractor_id: number | null
          worker_type: string | null
        }
        ComputedFields: never
        Insert: {
          display_order?: number | null
          id?: number | null
          name?: string | null
          resignation_date?: string | null
          show_in_assignment?: boolean | null
          subcontractor_id?: number | null
          worker_type?: string | null
        }
        Update: {
          display_order?: number | null
          id?: number | null
          name?: string | null
          resignation_date?: string | null
          show_in_assignment?: boolean | null
          subcontractor_id?: number | null
          worker_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "workers_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: true
            referencedRelation: "Subcontractors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workers_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: true
            referencedRelation: "subcontractors_directory"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      _active_worker_id_by_name: { Args: { p_name: string }; Returns: number }
      _allocate_paid_leave_usage: {
        Args: { p_request_id: number }
        Returns: undefined
      }
      _approver_name: { Args: { p_declared_name: string }; Returns: string }
      _assert_staff_linkable: {
        Args: { p_caller: string; p_lock?: boolean; p_staff_id: number }
        Returns: {
          auth_user_id: string | null
          created_at: string | null
          id: number
          is_approver: boolean
          lineworks_user_id: string | null
          name: string
          role: string | null
          worker_id: number | null
        }
        SetofOptions: {
          from: "*"
          to: "office_staff"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _assert_worker_mergeable: {
        Args: { p_caller: string; p_lock?: boolean; p_worker_id: number }
        Returns: {
          address: string | null
          auth_user_id: string | null
          birthDate: string | null
          contactInfo: string | null
          cpdsNumber: string | null
          created_at: string
          department_id: number | null
          display_order: number | null
          employment_type: string | null
          exclude_from_daily_report: boolean
          hireDate: string | null
          id: number
          kana: string | null
          lineworks_user_id: string | null
          name: string | null
          on_leave_of_absence: boolean
          order: number | null
          paid_leave_eligible: boolean
          resignation_date: string | null
          show_in_assignment: boolean
          stamp_url: string | null
          subcontractor_id: number | null
          weekly_work_days: number | null
          weekly_work_hours: number | null
          worker_type: string
        }
        SetofOptions: {
          from: "*"
          to: "Workers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _break_overlap_minutes: {
        Args: { p_date: string; p_from: number; p_to: number; p_worker: string }
        Returns: number
      }
      _calc_early_overtime_hours: {
        Args: { p_end: string; p_overtime: number; p_start: string }
        Returns: number
      }
      _calc_early_split: {
        Args: {
          p_date: string
          p_end: string
          p_overtime: number
          p_project_id: number
          p_start: string
        }
        Returns: Record<string, unknown>
      }
      _create_paid_leave_request: {
        Args: {
          p_assignment_id: number
          p_date: string
          p_insufficient: boolean
          p_part: string
          p_reason: string
          p_source: string
          p_worker_id: number
        }
        Returns: number
      }
      _delete_paid_leave_assignment: {
        Args: { p_assignment_id: number }
        Returns: undefined
      }
      _early_rule_active: { Args: { p_date: string }; Returns: boolean }
      _early_rule_start_date: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      _effective_worker: {
        Args: { p_worker_id: number; p_worker_name: string }
        Returns: Record<string, unknown>
      }
      _enqueue_cert_expiry_digest: {
        Args: { p_days?: number; p_today?: string }
        Returns: number
      }
      _enqueue_notification: {
        Args: {
          p_kind: string
          p_message: string
          p_recipient_id: number
          p_recipient_type: string
          p_source_id: number
          p_source_table: string
        }
        Returns: undefined
      }
      _enqueue_paid_leave_reminders: {
        Args: { p_today?: string }
        Returns: number
      }
      _enqueue_paid_leave_to_office: {
        Args: {
          p_except_worker?: number
          p_kind: string
          p_message: string
          p_request_id: number
        }
        Returns: undefined
      }
      _enqueue_paid_leave_to_worker: {
        Args: {
          p_kind: string
          p_message: string
          p_request_id: number
          p_worker_id: number
        }
        Returns: undefined
      }
      _estimate_cost_number_ok: {
        Args: { p_allow_zero: boolean; p_value: Json }
        Returns: boolean
      }
      _fmt_hours: { Args: { p: number }; Returns: string }
      _insert_paid_leave_assignment: {
        Args: { p_date: string; p_part: string; p_worker_id: number }
        Returns: number
      }
      _is_non_working_day: { Args: { p_date: string }; Returns: boolean }
      _is_paid_leave_approver: {
        Args: { p_request_id: number }
        Returns: boolean
      }
      _kick_lineworks_dispatch: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      _late_overtime_total: {
        Args: { p_date: string; p_project_id: number; p_worker_name: string }
        Returns: number
      }
      _leave_part: { Args: { p_title: string }; Returns: string }
      _leave_target_worker: {
        Args: { p_worker_id: number; p_worker_name: string }
        Returns: Record<string, unknown>
      }
      _leave_weight: { Args: { p_title: string }; Returns: number }
      _lineworks_dispatch_tick: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      _lineworks_dispatch_url: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      _nonnull_all_distinct: { Args: { p_ids: number[] }; Returns: boolean }
      _notify_paid_leave_pending: {
        Args: { p_request_id: number }
        Returns: undefined
      }
      _notify_paid_leave_pending_many: {
        Args: { p_ids: number[] }
        Returns: undefined
      }
      _paid_leave_available: {
        Args: {
          p_date: string
          p_exclude_request?: number
          p_worker_id: number
        }
        Returns: number
      }
      _paid_leave_current_approver: {
        Args: { p_request_id: number }
        Returns: number
      }
      _paid_leave_event_decider: {
        Args: { p_approver: number; p_decided_by: number }
        Returns: number
      }
      _paid_leave_grant_remaining: {
        Args: { p_exclude_request?: number; p_grant_id: number }
        Returns: number
      }
      _paid_leave_in_batch: { Args: { p_group: string }; Returns: boolean }
      _paid_leave_on_assignment_added: {
        Args: {
          p_assignment_id: number
          p_date: string
          p_part: string
          p_worker_id: number
        }
        Returns: undefined
      }
      _paid_leave_on_assignment_removed: {
        Args: { p_assignment_id: number }
        Returns: undefined
      }
      _paid_leave_part: { Args: { p_title: string }; Returns: string }
      _paid_leave_range_text: { Args: { p_ids: number[] }; Returns: string }
      _paid_leave_title: { Args: { p_part: string }; Returns: string }
      _paid_leave_was_notified: {
        Args: { p_kind: string; p_request_id: number }
        Returns: boolean
      }
      _paid_leave_when: {
        Args: { p_date: string; p_part: string }
        Returns: string
      }
      _project_label: { Args: { p_project_id: number }; Returns: string }
      _put_worker_departure: {
        Args: {
          p_date: string
          p_departure_time: string
          p_project_id: number
          p_worker: string
        }
        Returns: number
      }
      _reallocate_paid_leave_requests: {
        Args: { p_request_ids: number[] }
        Returns: undefined
      }
      _refresh_worker_departure: {
        Args: { p_date: string; p_worker: string }
        Returns: undefined
      }
      _subcontractor_in_ukeoi: {
        Args: {
          p_date: string
          p_project_id: number
          p_subcontractor_id: number
        }
        Returns: boolean
      }
      _sync_overtime_approval: {
        Args: {
          p_date: string
          p_project_id: number
          p_reason: string
          p_total: number
          p_worker_name: string
        }
        Returns: undefined
      }
      _sync_overtime_approval_from_records: {
        Args: {
          p_date: string
          p_project_id: number
          p_reason: string
          p_worker_name: string
        }
        Returns: undefined
      }
      _sync_task_record_approvals: {
        Args: {
          p_allowance: boolean
          p_date: string
          p_overtime: boolean
          p_project_id: number
          p_reason: string
          p_worker_name: string
        }
        Returns: undefined
      }
      _sync_work_allowance_approval: {
        Args: {
          p_date: string
          p_project_id: number
          p_task_names: string[]
          p_worker_name: string
        }
        Returns: undefined
      }
      _time_minutes: { Args: { p_time: string }; Returns: number }
      _today_jst: { Args: Record<PropertyKey, never>; Returns: string }
      _try_parse_date: { Args: { p: string }; Returns: string }
      _unapproved_early_total: {
        Args: { p_date: string; p_project_id: number; p_worker_name: string }
        Returns: number
      }
      _upsert_task_record: {
        Args: {
          p_date: string
          p_project_id: number
          p_row: Json
          p_worker_name: string
        }
        Returns: number
      }
      acknowledge_approvals: {
        Args: {
          p_allowance_ids: number[]
          p_overtime_ids: number[]
          p_worker_id: number
          p_worker_name: string
        }
        Returns: undefined
      }
      add_paid_leave_adjustment: {
        Args: { p_delta: number; p_grant_id: number; p_reason: string }
        Returns: number
      }
      add_project_task: {
        Args: {
          p_name: string
          p_order: number
          p_project_id: number
          p_worker_id: number
          p_worker_name?: string
        }
        Returns: {
          created_at: string
          endDate: string | null
          estimated_amount: number
          id: number
          name: string | null
          order: number | null
          progress_percentage: number | null
          projectId: number | null
          serviceMasterId: number | null
          startDate: string | null
          status: string | null
          target_hours: number | null
        }
        SetofOptions: {
          from: "*"
          to: "ProjectTasks"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_delete_task_record: { Args: { p_id: number }; Returns: undefined }
      admin_update_task_record: {
        Args: { p_changes: Json; p_id: number }
        Returns: Json
      }
      approve_estimate: { Args: { p_estimate_id: number }; Returns: undefined }
      approve_overtime: {
        Args: {
          p_approver_name: string
          p_approver_worker_id: number
          p_expected_hours?: number
          p_expected_updated_at?: string
          p_id: number
        }
        Returns: undefined
      }
      approve_work_allowance: {
        Args: {
          p_approver_name: string
          p_approver_worker_id: number
          p_expected_task_names?: string[]
          p_expected_updated_at?: string
          p_id: number
        }
        Returns: undefined
      }
      assert_can_delete_worker: {
        Args: { p_caller: string; p_lock?: boolean; p_worker_id: number }
        Returns: {
          address: string | null
          auth_user_id: string | null
          birthDate: string | null
          contactInfo: string | null
          cpdsNumber: string | null
          created_at: string
          department_id: number | null
          display_order: number | null
          employment_type: string | null
          exclude_from_daily_report: boolean
          hireDate: string | null
          id: number
          kana: string | null
          lineworks_user_id: string | null
          name: string | null
          on_leave_of_absence: boolean
          order: number | null
          paid_leave_eligible: boolean
          resignation_date: string | null
          show_in_assignment: boolean
          stamp_url: string | null
          subcontractor_id: number | null
          weekly_work_days: number | null
          weekly_work_hours: number | null
          worker_type: string
        }
        SetofOptions: {
          from: "*"
          to: "Workers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      assert_can_manage_staff_login: {
        Args: { p_caller: string; p_lock?: boolean; p_staff_id: number }
        Returns: {
          auth_user_id: string | null
          created_at: string | null
          id: number
          is_approver: boolean
          lineworks_user_id: string | null
          name: string
          role: string | null
          worker_id: number | null
        }
        SetofOptions: {
          from: "*"
          to: "office_staff"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      assert_can_manage_worker_login: {
        Args: { p_caller: string; p_lock?: boolean; p_worker_id: number }
        Returns: {
          address: string | null
          auth_user_id: string | null
          birthDate: string | null
          contactInfo: string | null
          cpdsNumber: string | null
          created_at: string
          department_id: number | null
          display_order: number | null
          employment_type: string | null
          exclude_from_daily_report: boolean
          hireDate: string | null
          id: number
          kana: string | null
          lineworks_user_id: string | null
          name: string | null
          on_leave_of_absence: boolean
          order: number | null
          paid_leave_eligible: boolean
          resignation_date: string | null
          show_in_assignment: boolean
          stamp_url: string | null
          subcontractor_id: number | null
          weekly_work_days: number | null
          weekly_work_hours: number | null
          worker_type: string
        }
        SetofOptions: {
          from: "*"
          to: "Workers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      assert_can_merge_worker_into_staff: {
        Args: {
          p_caller: string
          p_lock?: boolean
          p_staff_id: number
          p_worker_id: number
        }
        Returns: {
          address: string | null
          auth_user_id: string | null
          birthDate: string | null
          contactInfo: string | null
          cpdsNumber: string | null
          created_at: string
          department_id: number | null
          display_order: number | null
          employment_type: string | null
          exclude_from_daily_report: boolean
          hireDate: string | null
          id: number
          kana: string | null
          lineworks_user_id: string | null
          name: string | null
          on_leave_of_absence: boolean
          order: number | null
          paid_leave_eligible: boolean
          resignation_date: string | null
          show_in_assignment: boolean
          stamp_url: string | null
          subcontractor_id: number | null
          weekly_work_days: number | null
          weekly_work_hours: number | null
          worker_type: string
        }
        SetofOptions: {
          from: "*"
          to: "Workers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      cancel_paid_leave: {
        Args: { p_reason?: string; p_request_id: number }
        Returns: undefined
      }
      cancel_paid_leave_group: {
        Args: {
          p_group_id: string
          p_reason?: string
          p_worker_id: number
          p_worker_name: string
        }
        Returns: Json
      }
      claim_notification_outbox: {
        Args: { p_limit?: number }
        Returns: {
          attempts: number
          created_at: string
          id: number
          kind: string
          last_attempt_at: string | null
          last_error: string | null
          message: string
          recipient_id: number
          recipient_type: string
          sent_at: string | null
          source_id: number
          source_table: string
          status: string
        }[]
        SetofOptions: {
          from: "*"
          to: "notification_outbox"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      classify_paint_item: {
        Args: {
          p_color?: string
          p_excluded_reason?: string
          p_gloss?: string
          p_item_key: string
          p_kind?: string
          p_product_id?: number
          p_sample_name: string
          p_size_unit?: string
          p_size_value?: number
          p_skip_price?: boolean
        }
        Returns: number
      }
      confirm_subcontract_contract: {
        Args: { p_contract_id: string; p_unit_price: number }
        Returns: number
      }
      count_assignment_paid_leave_days: {
        Args: { p_from: string; p_to: string; p_worker_id: number }
        Returns: number
      }
      count_unread_password_change_logs: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      current_employee_id: { Args: Record<PropertyKey, never>; Returns: number }
      current_staff_role: { Args: Record<PropertyKey, never>; Returns: string }
      current_worker_id: { Args: Record<PropertyKey, never>; Returns: number }
      current_worker_name: { Args: Record<PropertyKey, never>; Returns: string }
      decide_paid_leave: {
        Args: {
          p_as_admin?: boolean
          p_comment?: string
          p_decision: string
          p_request_id: number
        }
        Returns: string
      }
      decide_paid_leave_group: {
        Args: {
          p_as_admin?: boolean
          p_comment?: string
          p_decision: string
          p_group_id: string
        }
        Returns: Json
      }
      delete_paid_leave_adjustment: {
        Args: { p_adjustment_id: number }
        Returns: undefined
      }
      delete_paid_leave_events: { Args: { p_ids: number[] }; Returns: number }
      delete_paid_leave_grant: {
        Args: { p_grant_id: number }
        Returns: undefined
      }
      delete_project: { Args: { p_project_id: number }; Returns: undefined }
      delete_staff_with_login: {
        Args: { p_caller: string; p_staff_id: number }
        Returns: string
      }
      delete_worker_project_day: {
        Args: { p_date: string; p_project_id: number; p_worker_name: string }
        Returns: undefined
      }
      delete_worker_with_login: {
        Args: { p_caller: string; p_worker_id: number }
        Returns: string
      }
      disable_schedule_share: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      get_my_login_id: { Args: Record<PropertyKey, never>; Returns: string }
      get_my_worker: {
        Args: Record<PropertyKey, never>
        Returns: {
          display_order: number
          id: number
          name: string
          worker_type: string
        }[]
      }
      get_next_estimate_seq: { Args: { date_prefix: string }; Returns: string }
      get_office_staff_emails: {
        Args: Record<PropertyKey, never>
        Returns: {
          email: string
          staff_id: number
        }[]
      }
      get_office_staff_login_ids: {
        Args: Record<PropertyKey, never>
        Returns: {
          legacy_email: string
          login_id: string
          staff_id: number
        }[]
      }
      get_paid_leave_admin_queue: {
        Args: Record<PropertyKey, never>
        Returns: {
          approver_name: string
          available_days: number
          created_at: string
          days: number
          group_id: string
          insufficient_balance: boolean
          leave_date: string
          part: string
          reason: string
          request_id: number
          requested_by_name: string
          source: string
          step: number
          step_count: number
          worker_id: number
          worker_name: string
        }[]
      }
      get_paid_leave_approval_queue: {
        Args: Record<PropertyKey, never>
        Returns: {
          available_days: number
          created_at: string
          days: number
          group_id: string
          insufficient_balance: boolean
          leave_date: string
          part: string
          proxy: boolean
          reason: string
          request_id: number
          requested_by_name: string
          source: string
          step: number
          step_count: number
          worker_id: number
          worker_name: string
        }[]
      }
      get_paid_leave_available: {
        Args: { p_date: string; p_worker_id?: number }
        Returns: number
      }
      get_paid_leave_balances: {
        Args: { p_on?: string; p_worker_id?: number }
        Returns: {
          adjusted_days: number
          expires_on: string
          grant_date: string
          grant_id: number
          granted_days: number
          remaining_days: number
          state: string
          used_days: number
          worker_id: number
        }[]
      }
      get_paid_leave_feed: {
        Args: { p_days?: number }
        Returns: {
          decided_by_name: string
          group_id: string
          id: number
          kind: string
          leave_date: string
          occurred_at: string
          part: string
          request_id: number
          worker_id: number
          worker_name: string
        }[]
      }
      get_paid_leave_form_data: {
        Args: { p_request_ids: number[] }
        Returns: {
          decided_by_name: string
          department_id: number
          request_id: number
          step: number
          worker_id: number
          worker_name: string
        }[]
      }
      get_paid_leave_obligations: {
        Args: { p_on?: string }
        Returns: {
          deadline: string
          grant_date: string
          grant_id: number
          granted_days: number
          shortfall_days: number
          taken_days: number
          worker_id: number
        }[]
      }
      get_project_cost_summaries: {
        Args: { p_project_ids: number[] }
        Returns: {
          items: Json
          project_id: number
          subcontractor_cost: number
          travel_hours: number
        }[]
      }
      get_project_delete_impact: {
        Args: { p_project_id: number }
        Returns: Json
      }
      get_project_ninku_summary: {
        Args: { p_as_of: string; p_project_ids?: number[] }
        Returns: {
          consumed_ninku: number
          project_id: number
          target_ninku: number
        }[]
      }
      get_public_schedule: {
        Args: { p_end: string; p_key: string; p_start: string }
        Returns: Json
      }
      get_substitute_holiday_candidates: {
        Args: { p_date: string; p_worker_id: number; p_worker_name: string }
        Returns: {
          remaining: number
          work_date: string
        }[]
      }
      get_task_record_presence: {
        Args: { p_end: string; p_start: string }
        Returns: {
          date: string
          project_id: number
          worker_name: string
        }[]
      }
      get_worker_login_ids: {
        Args: Record<PropertyKey, never>
        Returns: {
          banned: boolean
          linked_staff_id: number
          login_id: string
          worker_id: number
        }[]
      }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_approver_staff: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_declared_foreman: {
        Args: {
          p_project_id: number
          p_worker_id: number
          p_worker_name: string
        }
        Returns: boolean
      }
      is_declared_worker: {
        Args: { p_worker_id: number; p_worker_name: string }
        Returns: boolean
      }
      is_office_or_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_personal_worker: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_project_foreman: {
        Args: { p_project_id: number; p_worker_id: number }
        Returns: boolean
      }
      is_resigned: { Args: { p_resignation_date: string }; Returns: boolean }
      is_site_manager_approver: {
        Args: {
          p_project_id: number
          p_worker_id: number
          p_worker_name: string
        }
        Returns: boolean
      }
      is_site_manager_member: {
        Args: { p_project_id: number; p_worker_name: string }
        Returns: boolean
      }
      is_staff: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_subcontractor_worker: {
        Args: { p_worker_id: number }
        Returns: boolean
      }
      is_system_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      link_office_staff_auth_user: {
        Args: { p_auth_user_id: string; p_staff_id: number }
        Returns: undefined
      }
      link_staff_login: {
        Args: { p_auth_user_id: string; p_caller: string; p_staff_id: number }
        Returns: undefined
      }
      link_worker_login: {
        Args: { p_auth_user_id: string; p_caller: string; p_worker_id: number }
        Returns: undefined
      }
      link_worker_to_staff_login: {
        Args: { p_caller: string; p_staff_id: number; p_worker_id: number }
        Returns: undefined
      }
      log_admin_password_reset: {
        Args: {
          p_caller: string
          p_forwarded_for?: string
          p_ip_address?: string
          p_staff_id: number
          p_user_agent?: string
        }
        Returns: undefined
      }
      log_admin_worker_password_reset: {
        Args: {
          p_caller: string
          p_forwarded_for?: string
          p_ip_address?: string
          p_user_agent?: string
          p_worker_id: number
        }
        Returns: undefined
      }
      log_client_errors: { Args: { p_errors: Json }; Returns: number }
      log_password_change: { Args: { p_kind?: string }; Returns: undefined }
      login_id_email_domain: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      login_id_from_email: { Args: { p_email: string }; Returns: string }
      mark_password_change_logs_read: {
        Args: { p_until: string }
        Returns: undefined
      }
      merge_worker_login_into_staff: {
        Args: {
          p_caller: string
          p_expected_auth_user_id: string
          p_staff_id: number
          p_worker_id: number
        }
        Returns: string
      }
      my_foreman_project_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      my_site_manager_approver_project_ids: {
        Args: Record<PropertyKey, never>
        Returns: number[]
      }
      my_site_manager_member_keys: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      normalize_company_name: { Args: { p_name: string }; Returns: string }
      overwrite_paste: { Args: { paste_data: Json }; Returns: undefined }
      paint_item_key: {
        Args: { p_item_name: string; p_spec: string }
        Returns: string
      }
      purge_expired_estimates: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      recalc_project_early_overtime: {
        Args: { p_dry_run?: boolean; p_from_date: string; p_project_id: number }
        Returns: Json
      }
      regenerate_schedule_share_token: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      reorder_projects: {
        Args: { p_moved_id: number; p_ordered_ids: number[]; p_status: string }
        Returns: undefined
      }
      request_paid_leave: {
        Args: { p_date: string; p_part: string; p_reason?: string }
        Returns: number
      }
      resolve_approval_chain: {
        Args: { p_worker_id: number }
        Returns: {
          approver_worker_id: number
          department_id: number
          step: number
        }[]
      }
      restore_estimate: { Args: { p_estimate_id: number }; Returns: undefined }
      return_estimate: {
        Args: { p_estimate_id: number; p_reason: string }
        Returns: undefined
      }
      save_daily_report: { Args: { p_payload: Json }; Returns: Json }
      save_estimate_items_v2: {
        Args: { p_estimate_id: number; p_items: Json; p_sheets: Json }
        Returns: Json
      }
      save_estimate_v3: {
        Args: {
          p_approver_staff_id?: number
          p_estimate_id: number
          p_expected_updated_at?: string
          p_header: Json
          p_items: Json
          p_sheets: Json
          p_submit?: boolean
        }
        Returns: Json
      }
      save_paid_leave_grant: {
        Args: {
          p_basis?: Json
          p_days: number
          p_expires_on?: string
          p_grant_date: string
          p_note?: string
          p_pre_system_taken_days?: number
          p_source: string
          p_status?: string
          p_worker_id: number
        }
        Returns: number
      }
      save_paint_usage_rates: {
        Args: { p_product_id: number; p_rates: Json }
        Returns: undefined
      }
      save_worker_day_leave: {
        Args: {
          p_date: string
          p_entries: Json
          p_reason?: string
          p_worker_id: number
          p_worker_name: string
        }
        Returns: Json
      }
      save_worker_departure: {
        Args: {
          p_date: string
          p_departure_time: string
          p_expected_updated_at?: string
          p_project_id: number
          p_worker_name: string
        }
        Returns: Json
      }
      save_worker_leave_range: {
        Args: {
          p_dates: string[]
          p_reason?: string
          p_worker_id: number
          p_worker_name: string
        }
        Returns: Json
      }
      search_estimate_item_suggestions: {
        Args: { p_limit?: number; p_query: string }
        Returns: {
          last_used: string
          name: string
          spec: string
          unit: string
          unit_price: number
          use_count: number
        }[]
      }
      staff_id_for_auth_user: {
        Args: { p_auth_user_id: string }
        Returns: number
      }
      sync_password_fingerprint: {
        Args: { p_auth_user_id: string }
        Returns: undefined
      }
      unlink_worker_login: {
        Args: { p_caller: string; p_worker_id: number }
        Returns: string
      }
      update_estimate_fixed_fee_defaults: {
        Args: { p_settings: Json }
        Returns: undefined
      }
      withdraw_paid_leave: {
        Args: { p_request_id: number }
        Returns: undefined
      }
      worker_ban_state: {
        Args: { p_caller: string; p_worker_id: number }
        Returns: {
          auth_user_id: string
          shared: boolean
          should_ban: boolean
        }[]
      }
      worker_id_for_auth_user: {
        Args: { p_auth_user_id: string }
        Returns: number
      }
    }
    Enums: {
      [_ in never]: never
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
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const
