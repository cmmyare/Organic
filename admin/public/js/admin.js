$.ajaxSetup({ headers: { 'X-CSRF-Token': $('meta[name="csrf-token"]').attr('content') } });

const record_multiselects = $('select.js_record_multiselect');
if (record_multiselects.length && $.fn.select2) {
  record_multiselects.select2({
    width: '100%',
    closeOnSelect: false,
    scrollAfterSelect: true,
    selectionCssClass: 'origin-record-selection',
    dropdownCssClass: 'origin-record-dropdown',
  });
}
$(document).ajaxError(function (event, xhr) {
  if (xhr.status === 401) window.location.href = '/login';
});

$(function () {
  var $health_list = $('#health_list');
  if (!$health_list.length) return;

  function render_health(body) {
    var checks = (body && body.data && body.data.checks) || {};
    var names = Object.keys(checks);
    $health_list.empty();
    if (!names.length) {
      $health_list.append($('<li>').text('No checks reported.'));
      return;
    }
    names.forEach(function (name) {
      var check = checks[name];
      var ok = check.ok;
      var label = ok ? '✓ OK' : '✗ Not ready';
      if (check.detail) label += ' (' + check.detail + ')';
      $health_list.append(
        $('<li>')
          .addClass(ok ? 'origin-status-ok' : 'origin-status-bad')
          .append($('<strong>').text(name + ': '))
          .append(document.createTextNode(label))
      );
    });
  }

  $.ajax({ url: '/health/ready', dataType: 'json' })
    .done(render_health)
    .fail(function (xhr) { render_health(xhr.responseJSON); });
});

$(document).on('submit', 'form.js_ajax_form', function (event) {
  event.preventDefault();
  var $form = $(this);
  if ($form.hasClass('js_price_form') && !$form.data('confirmed')) {
    var $list = $('#price_confirm_modal .js_confirm_list').empty();
    $form.find('.js_price_input').each(function () {
      var value = String($(this).val()).trim();
      $list.append($('<li>').text($(this).data('label') + ': ' + $($(this).data('current')).val() + ' → ' + (value ? '$' + value : 'unchanged')));
    });
    var when = $form.find('[name="effective_from"]').val();
    $list.append($('<li>').text('Effective: ' + (when ? when.replace('T', ' ') + ' (immediately if not in the future)' : 'immediately')));
    bootstrap.Modal.getOrCreateInstance(document.getElementById('price_confirm_modal')).show();
    return;
  }
  $form.data('confirmed', false);
  var data = {};
  $form.find('input[name], select[name], textarea[name]').each(function () {
    if (this.name === '_csrf') return;
    if (this.type === 'checkbox' && $(this).data('list')) {
      data[this.name] = data[this.name] || [];
      if (this.checked) data[this.name].push(this.value);
    } else if (this.type === 'checkbox') {
      data[this.name] = this.checked;
    } else {
      data[this.name] = $(this).data('number') ? Number($(this).val()) : $(this).val();
    }
  });

  if ($form.hasClass('js_city_form')) {
    if (data.id) data.revision = Number(data.revision);
    data.charges = $form.find('.js_city_charge').map(function () {
      var charge = {};
      $(this).find('[data-charge-field]').each(function () {
        charge[this.dataset.chargeField] = this.type === 'checkbox' ? this.checked : this.value;
      });
      return charge;
    }).get();
    data.storage_types = [];
    for (const row of $form.find('.js_city_storage_type')) {
      const type = {};
      for (const input of row.querySelectorAll('[data-storage-field]')) {
        type[input.dataset.storageField] = input.value;
        if (input.type === 'checkbox') type[input.dataset.storageField] = input.checked;
      }
      data.storage_types.push(type);
    }
  }

  var $alert = $form.find('.form_alert').addClass('d-none').text('');
  $form.find('.is-invalid').removeClass('is-invalid');
  $form.find('.invalid-feedback').text('');
  var $submit = $form.find('[type="submit"]').prop('disabled', true);

  $.ajax({ url: $form.data('url'), method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
    .done(function () {
      if ($form.data('redirect')) window.location.href = $form.data('redirect');
      else window.location.reload();
    })
    .fail(function (xhr) {
      var error = (xhr.responseJSON && xhr.responseJSON.error) || { message: 'Something went wrong. Please try again.' };
      $alert.removeClass('d-none').text(error.message);
      $.each(error.fields || {}, function (name, message) {
        if (name === 'menu_ids') return $form.find('.js_menu_ids_error').text(message);
        $form.find('[name="' + name + '"]').addClass('is-invalid').siblings('.invalid-feedback').text(message);
      });
    })
    .always(function () { $submit.prop('disabled', false); });
});

$(document).on('click', '.js_post_action', function () {
  var $button = $(this);
  var data = { id: $button.data('id') };
  data[$button.data('field')] = String($button.data('value'));
  $.ajax({ url: $button.data('url'), method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
    .done(function () { window.location.reload(); })
    .fail(function (xhr) {
      var error = (xhr.responseJSON && xhr.responseJSON.error) || { message: 'Something went wrong. Please try again.' };
      $('#page_alert').removeClass('d-none alert-success').addClass('alert-danger').text(error.message);
    });
});

$(document).on('change', '#zone_warehouse_id', async function () {
  const warehouse = $(this);
  const types = $('#storage_type_id');
  const message = $('#zone_storage_message');
  const submit = warehouse.closest('form').find('button[type="submit"]');
  const previous = warehouse.data('request');
  if (previous) previous.abort();
  warehouse.removeData('request');
  types.empty().append($('<option>').val('').text('Choose a storage type')).prop('disabled', true);
  submit.prop('disabled', true);
  message.text('Select a warehouse to load available storage types.');
  if (!this.value) return;
  message.text('Loading storage types…');
  const request = $.getJSON('/get_storage_types', { warehouse_id: this.value });
  warehouse.data('request', request);
  try {
    const response = await request;
    if (warehouse.data('request') !== request) return;
    for (const type of response.data.storage_types) types.append($('<option>').val(type._id).text(type.name));
    if (!response.data.storage_types.length) {
      message.text('Add or enable a storage type in City Settings.');
      return;
    }
    message.text('');
    types.prop('disabled', false);
    submit.prop('disabled', false);
  } catch (error) {
    if (warehouse.data('request') !== request) return;
    message.text('Unable to load storage types.');
    if (error.responseJSON?.error?.message) message.text(error.responseJSON.error.message);
  }
});

$(document).on('change', '#admin_type', function () {
  $('#permission_section').toggleClass('d-none', $(this).val() !== '1');
});

$(document).on('change', '.js_select_all', function () {
  $(this).closest('.js_permission_group').find('input[name="menu_ids"]').prop('checked', this.checked);
});

$(document).on('change', '#menu_type', function () {
  $('#parent_menu_field').prop('hidden', $(this).val() !== 'child');
});

$(document).on('click', '.js_reset_password', function () {
  var $modal = $('#password_modal');
  $modal.find('[name="id"]').val($(this).data('id'));
  $modal.find('[name="password"]').val('');
  $modal.find('.js_admin_name').text($(this).data('name'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
});

$(document).on('click', '.js_view_permissions', function () {
  var $modal = $('#permissions_modal');
  var ids = String($(this).data('ids') || '').split(',').filter(Boolean);
  var $list = $modal.find('.js_permission_list').empty().append($('<li>').text('Loading…'));
  $modal.find('.js_admin_name').text($(this).data('name'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
  $.ajax({ url: '/get_menu_by_ids', method: 'POST', contentType: 'application/json', data: JSON.stringify({ ids: ids }), dataType: 'json' })
    .done(function (body) {
      $list.empty();
      if (!body.data.menus.length) $list.append($('<li>').text('No menus assigned.'));
      body.data.menus.forEach(function (menu) {
        var label = menu.title + (menu.url ? ' (' + menu.url + ')' : '') + (menu.is_hidden ? ' · additional' : '') + (menu.status === 0 ? ' · inactive' : '');
        $list.append($('<li>').text(label));
      });
    })
    .fail(function () { $list.empty().append($('<li>').text('Could not load permissions.')); });
});

$(document).on('click', '.js_theme_toggle', function () {
  var theme = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-bs-theme', theme);
  try { localStorage.setItem('origin_admin_theme', theme); } catch { return; }
});

$(document).on('click', '.js_sidebar_toggle', function () {
  if (window.matchMedia('(min-width: 992px)').matches) {
    var collapsed = document.documentElement.classList.toggle('origin-sidebar-collapsed');
    try { localStorage.setItem('origin_admin_sidebar', collapsed ? 'collapsed' : 'open'); } catch { return; }
  } else {
    bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('origin_sidebar')).toggle();
  }
});

$(document).on('change', '#unit_type', function () {
  var count = $(this).val() === 'COUNT';
  $('#base_unit').val(count ? 'piece' : 'gram');
  $('#allow_decimal').prop('disabled', count);
  if (count) $('#allow_decimal').prop('checked', false);
});

$(document).on('change', '#selling_unit_id', function () {
  $('.js_base_label').text($(this).find('option:selected').data('base') || 'base units');
  $('.js_qty_input').trigger('input');
});

$(document).on('click', '.js_price_confirm', function () {
  bootstrap.Modal.getOrCreateInstance(document.getElementById('price_confirm_modal')).hide();
  $('form.js_price_form').data('confirmed', true).trigger('submit');
});

$(document).on('input', '.js_price_input', function () {
  var $input = $(this);
  var current = Number($($input.data('current')).data('cents'));
  var value = String($input.val()).trim();
  var text = '—';
  if (current > 0 && /^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0) {
    var change = ((Math.round(Number(value) * 100) - current) / current) * 100;
    text = (change > 0 ? '+' : '') + change.toFixed(2) + '%';
  }
  $('.js_change_' + ($input.attr('id') === 'retail_price' ? 'RETAIL' : 'WHOLESALE')).text(text);
});

$(document).on('input', '.js_qty_input', function () {
  var factor = Number($('#selling_unit_id option:selected').data('factor'));
  var code = $('#selling_unit_id option:selected').data('code');
  var qty = Number($(this).val());
  $(this).siblings('.form-text').text(factor && qty > 0 ? '= ' + Number((qty / factor).toFixed(3)) + ' ' + code : '');
});
$(document).on('click', '.js_add_charge, .js_add_storage_type', function () {
  if ($(this).hasClass('js_add_storage_type')) {
    $('#city_storage_types').append(document.getElementById('city_storage_type_template').content.cloneNode(true));
    $('#city_storage_types input[data-storage-field="name"]').last().trigger('focus');
    return;
  }
  var row = document.getElementById('city_charge_template').content.cloneNode(true);
  $('#city_charges').append(row).find('.js_empty_charges').addClass('d-none');
  $('#city_charges .js_city_charge').last().find('.js_edit_charge').trigger('click');
});

$(document).on('click', '.js_edit_charge', function () {
  var $button = $(this);
  var $row = $button.closest('tr');
  var $editors = $row.find('.js_charge_editor');
  var $summaries = $row.find('.js_charge_summary');
  if ($editors.first().hasClass('d-none')) {
    $editors.removeClass('d-none');
    $summaries.addClass('d-none');
    $button.text('Done');
    $row.find('[data-charge-field="name"]').trigger('focus');
    return;
  }
  var $fields = $row.find('[data-charge-field]');
  var method = Number($fields.filter('[data-charge-field="calculation_type"]').val());
  var value = $fields.filter('[data-charge-field="default_value"]').val();
  var name = $fields.filter('[data-charge-field="name"]').val();
  var code = $fields.filter('[data-charge-field="code"]').val();
  $summaries.eq(0).empty().text(name).append($('<br>'), $('<small>').addClass('text-secondary').text(code));
  $summaries.eq(1).text($fields.filter('[data-charge-field="operation"]').find(':selected').text());
  $summaries.eq(2).text($fields.filter('[data-charge-field="calculation_type"]').find(':selected').text());
  $summaries.eq(3).text(method === 2 ? value + '%' : '$' + value);
  $summaries.eq(4).text(method === 0 || $fields.filter('[data-charge-field="allow_override"]').prop('checked') ? 'Yes' : 'No');
  $summaries.eq(5).text($fields.filter('[data-charge-field="is_required"]').prop('checked') ? 'Yes' : 'No');
  var active = $fields.filter('[data-charge-field="is_active"]').prop('checked');
  $summaries.eq(6).text(active ? 'Active' : 'Inactive').toggleClass('origin-status-ok', active);
  $summaries.eq(7).text($fields.filter('[data-charge-field="sort_order"]').val());
  $summaries.removeClass('d-none');
  $editors.addClass('d-none');
  $button.text('Edit');
});

$(document).on('click', '.js_remove_charge, .js_remove_storage_type', function () {
  $(this).closest('tr').remove();
  if ($(this).hasClass('js_remove_storage_type')) return;
  $('#city_charges .js_empty_charges').toggleClass('d-none', $('#city_charges .js_city_charge').length > 0);
});

$(document).on('click', '.js_cancel_purchase', function () {
  var $button = $(this);
  var $modal = $('#purchase_cancel_modal');
  $modal.find('[name="id"]').val($button.data('id'));
  $modal.find('[name="revision"]').val($button.data('revision'));
  $modal.find('[name="reason"]').val('');
  $modal.find('.form_alert').addClass('d-none').text('');
  $modal.find('.js_cancel_order_number').text($button.data('number'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
});

$(function () {
  var $form = $('#purchase_form');
  if (!$form.length) return;
  var $city = $('#purchase_city');
  var original_city = $city.val();
  var draft_id = $form.attr('data-draft-id');
  var original_revision = $form.data('config-revision');
  var $warehouse = $('#warehouse_id');
  var $supplier = $('#supplier_id');
  var $charges = $('#purchase_charges');
  var $submit = $form.find('[type="submit"]');
  var $alert = $form.find('.form_alert');
  var $reload = $('.js_reload_charges');
  var $review = $('.js_review_charges');
  var $reviewed = $('.js_charge_reviewed');
  var $old_charges = $('#saved_purchase_charges');
  var definitions = [];
  var city_revision = null;
  var pending;
  var previous_inputs = new Map();
  var stale_revision = null;
  var charge_methods = ['manual', 'fixed', 'percentage'];

  function scaled(value, factor, max_decimals) {
    var parts = /^(\d{1,16})(?:\.(\d{1,9}))?$/.exec(String(value).trim());
    if (!parts || (parts[2] || '').length > max_decimals) return null;
    var fraction = parts[2] || '';
    var scale = 10n ** BigInt(fraction.length);
    var numerator = BigInt(parts[1] + fraction) * factor;
    var result = numerator / scale;
    return numerator % scale === 0n && result <= BigInt(Number.MAX_SAFE_INTEGER) ? result : null;
  }

  function decimal(cents) {
    var amount = BigInt(cents);
    return String(amount / 100n) + '.' + String(amount % 100n).padStart(2, '0');
  }

  function money(cents) {
    return (cents < 0n ? '−' : '') + '$' + decimal(cents < 0n ? -cents : cents);
  }

  function calculate_preview() {
    var subtotal = 0n;
    $('#purchase_items .js_purchase_item').each(function () {
      var $row = $(this);
      var $product = $row.find('.js_purchase_product option:selected');
      var $unit = $row.find('.js_purchase_unit option:selected');
      $row.find('.js_selling_unit').text($product.data('selling-unit') || '—');
      var weighted = $unit.data('weight') === true;
      var factor = BigInt(weighted ? $unit.data('factor') : 1);
      var quantity = scaled($row.find('.js_purchase_qty').val(), factor, weighted ? 9 : 0);
      var cost = scaled($row.find('.js_purchase_cost').val(), 100n, 2);
      if (!$product.val() || !$unit.val() || !quantity || cost === null) {
        $row.find('.js_line_total').text('—');
        return;
      }
      var line = (quantity * cost * 2n + factor) / (factor * 2n);
      subtotal += line;
      $row.find('.js_line_total').text(money(line));
    });

    var additions = 0n;
    var deductions = 0n;
    var $summary = $('#purchase_charge_summary').empty();
    definitions.forEach(function (charge) {
      var percentage = charge.calculation_type === 2;
      var $input = $('#charge_' + charge._id);
      var input = scaled($input.val(), 100n, 2);
      if (input === null && charge.calculation_type === 0 && charge.is_required) return;
      var value = input ?? BigInt(percentage ? charge.default_percentage_bps : charge.default_amount_cents);
      var amount = percentage ? (subtotal * value + 5000n) / 10000n : value;
      if (charge.operation === 0) additions += amount;
      else deductions += amount;
      var name = charge.name + (percentage ? ' (' + decimal(value) + '%)' : '');
      $summary.append($('<dt>').addClass('col-7 fw-normal text-break').text(name),
        $('<dd>').addClass('col-5 text-end').text(money(charge.operation === 1 ? -amount : amount)));
    });
    $('#purchase_subtotal').text(money(subtotal));
    $('#purchase_additions').text(money(additions));
    $('#purchase_deductions').text(money(deductions));
    var total = subtotal + additions - deductions;
    $('#purchase_total').text(money(total)).toggleClass('origin-status-bad', total < 0n).toggleClass('origin-status-ok', total >= 0n);
  }

  function load_settings(keep_inputs) {
    if (pending) pending.abort();
    var city_id = $city.val();
    var selected_ids = [$supplier.val(), $warehouse.val()];
    if (keep_inputs) {
      $charges.find('input[data-editable="true"]').each(function () {
        previous_inputs.set(this.dataset.chargeId, { value: this.value, method: Number(this.dataset.method), name: this.dataset.chargeName });
      });
    } else {
      previous_inputs.clear();
      stale_revision = null;
    }
    city_revision = null;
    definitions = [];
    $charges.empty();
    $review.addClass('d-none');
    $reviewed.prop('checked', false);
    $reload.addClass('d-none');
    $submit.prop('disabled', true);
    $supplier.add($warehouse).empty().append($('<option>').val('').text('Choose a city first')).prop('disabled', true);
    $old_charges.toggle(city_id === original_city);
    calculate_preview();
    $('.js_charge_status').text(city_id ? 'Loading city settings…' : 'Select a city to load its charges.');
    if (!city_id) return;
    pending = $.getJSON('/get_city_procurement_settings', { city_id: city_id, mode: draft_id ? 'edit' : 'add' })
      .done(function (body) {
        var data = body.data;
        var changed = (draft_id && city_id === original_city && original_revision !== data.revision) ||
          (stale_revision !== null && stale_revision !== data.revision);
        city_revision = data.revision;
        definitions = data.charges;
        $review.toggleClass('d-none', !changed);
        if (changed) $old_charges.prop('open', true);
        $('.js_charge_status').text(definitions.length ? 'Loaded from ' + data.name : 'No active charges for ' + data.name + '.');
        [$supplier, $warehouse].forEach(function ($select, index) {
          var options = index === 0 ? data.suppliers : data.warehouses;
          $select.empty().append($('<option>').val('').text(options.length ? 'Choose an option' : 'None available')).prop('disabled', false);
          options.forEach(function (row) { $select.append($('<option>').val(row._id).text(row.name)); });
          if (keep_inputs && selected_ids[index]) $select.val(selected_ids[index]);
          else if (city_id === original_city && $select.data('saved-id')) {
            var saved_id = $select.data('saved-id');
            if (options.some(function (row) { return row._id === saved_id; })) $select.val(saved_id);
            else $select.children().first().text(($select.data('saved-name') || 'Saved selection') + ' is unavailable');
          }
          if (!$select.val()) $select.val('');
        });
        if (!draft_id && !$('#purchase_date').data('changed')) $('#purchase_date').val(data.today);
        definitions.forEach(function (charge) {
          var percentage = charge.calculation_type === 2;
          var editable = charge.calculation_type === 0 || (charge.allow_override && data.can_override);
          var default_value = decimal(percentage ? charge.default_percentage_bps : charge.default_amount_cents);
          var id = 'charge_' + charge._id;
          var label = charge.name + ' (' + charge_methods[charge.calculation_type] + (percentage ? ', % of subtotal' : ', ' + data.currency) + ')';
          var $field = $('<div>').addClass('col-md-6').append($('<label>').addClass('form-label').attr('for', id).text(label));
          var $input = $('<input>').addClass('form-control').attr({ id: id, inputmode: 'decimal', maxlength: 19,
            'data-editable': editable, 'data-charge-id': charge._id, 'data-method': charge.calculation_type, 'data-charge-name': charge.name });
          var previous = previous_inputs.get(charge._id);
          if (!previous && draft_id && city_id === original_city && !previous_inputs.has(charge._id)) {
            var $saved = $old_charges.find('[data-id="' + charge._id + '"]');
            if ($saved.length && $saved.attr('data-entered') !== '') previous = { value: decimal($saved.attr('data-entered')), method: $saved.data('method') };
          }
          if (editable) {
            $input.attr('placeholder', default_value).prop('required', charge.calculation_type === 0 && charge.is_required);
            if (previous && previous.method === charge.calculation_type) $input.val(previous.value);
            if (charge.calculation_type === 0 && charge.is_required) {
              $field.append($input, $('<div>').addClass('form-text').text('Enter the amount for this purchase.'));
            } else $field.append($input);
          } else {
            var keep_override = previous && previous.method === charge.calculation_type && !changed && city_revision === original_revision;
            $input.prop('readonly', true).val(keep_override ? previous.value : default_value);
            $field.append($input);
          }
          $charges.append($field);
        });
        if (changed) {
          var $previous = $('<ul>').addClass('col-12 small text-secondary mb-0');
          previous_inputs.forEach(function (input, id) {
            if (input.value === '') return;
            var $current = $('#charge_' + id);
            if (!$current.length || !$current.is('[data-editable="true"]') || $current.data('method') !== input.method) {
              $previous.append($('<li>').text(input.name + ' · previous entry ' + input.value));
            }
          });
          if ($previous.children().length) $charges.append($previous);
        }
        $submit.prop('disabled', changed);
        calculate_preview();
      })
      .fail(function (xhr, status) {
        if (status === 'abort') return;
        $('.js_charge_status').text(xhr.responseJSON?.error.message || 'City settings could not be loaded.');
        $reload.removeClass('d-none');
      });
  }

  $form.on('click', '.js_leave_purchase', function (event) {
    if (!document.referrer) return;
    var previous = new URL(document.referrer);
    if (previous.origin === window.location.origin && ['/purchase_order_list', '/purchase_order_details', '/supplier_purchase_history'].includes(previous.pathname)) {
      event.preventDefault();
      window.location.href = previous.href;
    }
  });
  $city.on('change', function () { load_settings(false); });
  $('#purchase_date').on('change', function () { $(this).data('changed', true); });
  $reload.on('click', function () { load_settings(true); });
  $reviewed.on('change', function () { $submit.prop('disabled', !this.checked || city_revision === null); });

  $form.on('click', '.js_add_purchase_item', function () {
    if ($('#purchase_items .js_purchase_item').length >= 100) return;
    $('#purchase_items').append(document.getElementById('purchase_item_template').content.cloneNode(true));
    $('#purchase_items .js_purchase_item').last().find('select').first().trigger('focus');
  }).on('click', '.js_remove_item', function () {
    $(this).closest('tr').remove();
    calculate_preview();
  }).on('change input', '#purchase_items input, #purchase_items select, #purchase_charges input', calculate_preview);

  $form.on('submit', function (event) {
    event.preventDefault();
    if (city_revision === null || (!$review.hasClass('d-none') && !$reviewed.prop('checked'))) return;
    var data = Object.fromEntries($form.serializeArray().map(function (field) { return [field.name, field.value]; }));
    data.intent = event.originalEvent?.submitter?.value || 'draft';
    data.procurement_revision = city_revision;
    if ($reviewed.prop('checked')) data.review_configuration = city_revision;
    if (draft_id) {
      data.id = draft_id;
      data.revision = $form.data('draft-revision');
    }
    data.items = $('#purchase_items .js_purchase_item').map(function () {
      var $row = $(this);
      return { product_id: $row.find('.js_purchase_product').val(), purchase_unit_id: $row.find('.js_purchase_unit').val(),
        quantity: $row.find('.js_purchase_qty').val(), unit_cost: $row.find('.js_purchase_cost').val() };
    }).get();
    data.charges = [];
    for (var input of $charges.find('input[data-editable="true"]')) {
      if (!input.value.trim()) continue;
      var value = scaled(input.value, 100n, 2);
      if (value === null) {
        $alert.removeClass('d-none').text('Enter a valid charge amount or percentage.');
        input.focus();
        return;
      }
      data.charges.push({ charge_id: input.dataset.chargeId, value: Number(value) });
    }
    $alert.addClass('d-none');
    $submit.prop('disabled', true);
    $city.prop('disabled', true);
    $.ajax({ url: $form.data('url'), method: 'POST', contentType: 'application/json', dataType: 'json', data: JSON.stringify(data) })
      .done(function (response) {
        window.location.href = $form.data('can-view') ? '/purchase_order_details?id=' + response.data.id : $form.data('list-url');
      })
      .fail(function (xhr) {
        var error = xhr.responseJSON?.error;
        $alert.removeClass('d-none').text(error?.message || 'The purchase could not be saved. Try again.');
        if (error?.code === 'CONFIGURATION_CHANGED') {
          stale_revision = city_revision;
          city_revision = null;
          $reload.removeClass('d-none');
        }
        window.scrollTo(0, 0);
      })
      .always(function () {
        $city.prop('disabled', false);
        if (city_revision !== null) $submit.prop('disabled', false);
      });
  });
  if (original_city) load_settings(true);
  else calculate_preview();
});
